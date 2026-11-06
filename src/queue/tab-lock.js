import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { get, getFlowHome } from '../utils/config.js';

/**
 * Cross-process lock on the shared Flow tab.
 *
 * Hermes, Claude Code and Gentle each run their own MCP process, and all of
 * them drive the same Chrome tab. The in-memory job queue only serialises calls
 * inside one process, so without this a second process could type into, or
 * navigate away from, a generation the first one is running.
 *
 * The lock is a file created atomically (hard link of a fully written temp
 * file, which fails if the target exists). It records who holds the tab, so a
 * caller that has to give up can say which tool, pid and for how long. Its
 * holder refreshes heartbeatAt while it works; a lock whose pid is dead, or
 * whose heartbeat is older than tabLockStaleMs, is taken over.
 */

// Tools that never touch the page. Everything else holds the tab lock.
const TAB_FREE_TOOLS = new Set([
  'flow_compile_video_prompt',
  'flow_queue_status',
  'flow_queue_reset',
  'flow_disconnect',
]);

const DEFAULT_WAIT_MS = 20000;
const DEFAULT_STALE_MS = 120000;
const DEFAULT_HEARTBEAT_MS = 15000;
const DEFAULT_POLL_MS = 250;
// The mutex guards a few synchronous file operations, so a live holder keeps
// it for microseconds. Past this age its holder is frozen or its pid reused.
const MUTEX_STALE_MS = 10000;
const MUTEX_WAIT_MS = 2000;

// Locks this process holds, so an exit mid-call does not strand the tab.
const held = new Map();
process.once('exit', () => {
  for (const [token, entry] of held) releaseIfOwned(entry.file, token);
});

export function toolNeedsTab(name) {
  return !TAB_FREE_TOOLS.has(name);
}

export function tabLockPath(home = getFlowHome()) {
  return path.join(home, 'locks', 'flow-tab.lock');
}

function settings(opts) {
  return {
    file: opts.file || tabLockPath(),
    waitMs: opts.waitMs ?? get('tabLockWaitMs', DEFAULT_WAIT_MS),
    // A holder refreshes heartbeatAt every heartbeatMs while its process
    // works, so only a hung or dead holder goes this long without a beat.
    staleMs: opts.staleMs ?? get('tabLockStaleMs', DEFAULT_STALE_MS),
    heartbeatMs: opts.heartbeatMs ?? get('tabLockHeartbeatMs', DEFAULT_HEARTBEAT_MS),
    // A call that never settles stops beating after this long, so its lock
    // goes stale instead of blocking every other process forever.
    maxHoldMs: opts.maxHoldMs ?? get('jobTimeoutMs', 300000),
    pollMs: opts.pollMs ?? DEFAULT_POLL_MS,
  };
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists but belongs to another user.
    return err.code === 'EPERM';
  }
}

function readRaw(file) {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function ageSince(iso, now) {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : Math.max(0, now - at);
}

function parseHolder(raw, now) {
  if (raw === null) return null;
  try {
    const holder = JSON.parse(raw);
    return {
      ...holder,
      ageMs: ageSince(holder.startedAt, now),
      heartbeatAgeMs: ageSince(holder.heartbeatAt ?? holder.startedAt, now),
    };
  } catch {
    // Records are linked into place fully written, so unreadable content is
    // debris, not a lock being created.
    return { pid: null, tool: 'unknown', startedAt: null, token: null, ageMs: null, heartbeatAgeMs: null, corrupt: true };
  }
}

/** Who holds the tab right now, or null. Adds ageMs (since start) and heartbeatAgeMs. */
export function readTabLock(file = tabLockPath(), now = Date.now()) {
  return parseHolder(readRaw(file), now);
}

function isStale(holder, staleMs) {
  if (holder.corrupt) return true;
  if (!isProcessAlive(holder.pid)) return true;
  return holder.heartbeatAgeMs === null || holder.heartbeatAgeMs > staleMs;
}

function tryCreate(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${record.token}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record));
  try {
    fs.linkSync(tmp, file);
    return true;
  } catch (err) {
    if (err.code === 'EEXIST') return false;
    throw err;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

const pause = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  Atomics.wait(pause, 0, 0, ms);
}

function isAbandoned(owner) {
  return owner.corrupt || !isProcessAlive(owner.pid) || owner.ageMs === null || owner.ageMs > MUTEX_STALE_MS;
}

// Remove a mutex whose holder died. Only the caller that wins the claim file
// for that exact record may remove it, and nothing else can replace a mutex
// that still exists, so the check and the removal cannot be split by a rival.
function recoverMutex(mutex, raw) {
  const claim = `${mutex}.claim.${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12)}`;
  const record = { pid: process.pid, startedAt: new Date().toISOString(), token: crypto.randomUUID() };
  if (!tryCreate(claim, record)) {
    // A claim outlives its creator only if that process died mid-recovery.
    const other = readRaw(claim);
    if (other !== null && isAbandoned(parseHolder(other, Date.now()))) fs.rmSync(claim, { force: true });
    return;
  }
  try {
    if (readRaw(mutex) === raw) fs.rmSync(mutex, { force: true });
  } finally {
    fs.rmSync(claim, { force: true });
  }
}

/**
 * Run fn while holding the lock's mutex, a second exclusive file. Every change
 * to an existing lock (takeover, heartbeat, release) happens under it, so a
 * lock is only ever removed by someone who has just re-read it.
 * Returns false, without running fn, if the mutex stays busy.
 */
function withMutex(file, fn) {
  const mutex = `${file}.mutex`;
  const record = { pid: process.pid, startedAt: new Date().toISOString(), token: crypto.randomUUID() };
  const deadline = Date.now() + MUTEX_WAIT_MS;
  while (!tryCreate(mutex, record)) {
    const raw = readRaw(mutex);
    if (raw !== null && isAbandoned(parseHolder(raw, Date.now()))) recoverMutex(mutex, raw);
    if (Date.now() >= deadline) return false;
    sleepSync(2);
  }
  try {
    fn();
    return true;
  } finally {
    if (parseHolder(readRaw(mutex), Date.now())?.token === record.token) fs.rmSync(mutex, { force: true });
  }
}

// Remove the lock we judged stale, but only if it is still that holder and
// still stale once re-read under the mutex. Whoever removes it then competes
// for the empty slot like any other caller.
function takeOver(file, staleRaw, staleMs) {
  const judged = parseHolder(staleRaw, Date.now());
  withMutex(file, () => {
    const raw = readRaw(file);
    if (raw === null) return;
    const current = parseHolder(raw, Date.now());
    const same = judged.corrupt ? raw === staleRaw : current.token === judged.token;
    if (same && isStale(current, staleMs)) fs.rmSync(file, { force: true });
  });
}

// Rewrite our own record with a fresh heartbeatAt. The rename replaces the
// file atomically; the mutex guarantees it is still ours when we do.
function beat(file, token) {
  withMutex(file, () => {
    const current = parseHolder(readRaw(file), Date.now());
    if (!current || current.token !== token) return;
    const { ageMs, heartbeatAgeMs, ...record } = current;
    const tmp = `${file}.${process.pid}.${token}.beat`;
    fs.writeFileSync(tmp, JSON.stringify({ ...record, heartbeatAt: new Date().toISOString() }));
    fs.renameSync(tmp, file);
  });
}

function releaseIfOwned(file, token) {
  const entry = held.get(token);
  if (entry) clearInterval(entry.timer);
  held.delete(token);
  const removeIfMine = () => {
    const holder = readTabLock(file);
    if (holder && holder.token === token) fs.rmSync(file, { force: true });
  };
  // Without the mutex (its holder hung) we still release what is ours.
  if (!withMutex(file, removeIfMine)) removeIfMine();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function busyError(holder, waitedMs, file) {
  const age = holder.ageMs === null ? 'an unknown time' : `${Math.round(holder.ageMs / 1000)}s`;
  return new FlowError(
    ErrorCodes.JOB_IN_PROGRESS,
    `The Flow tab is busy: ${holder.tool} (pid ${holder.pid}) has been using it for ${age}. ` +
      `Waited ${Math.round(waitedMs / 1000)}s for it to finish. Retry this call later.`,
    {
      holder: { tool: holder.tool, pid: holder.pid, startedAt: holder.startedAt, ageMs: holder.ageMs },
      waitedMs,
      lockFile: file,
    }
  );
}

/**
 * Take the tab for `tool`. Waits up to waitMs for another holder, takes over a
 * stale lock, and otherwise throws JOB_IN_PROGRESS naming the holder.
 * @returns {{ release: () => void, holder: object }}
 */
export async function acquireTabLock(tool, opts = {}) {
  const { file, waitMs, staleMs, heartbeatMs, maxHoldMs, pollMs } = settings(opts);
  const record = { pid: process.pid, tool, startedAt: null, heartbeatAt: null, token: crypto.randomUUID() };
  const started = Date.now();

  for (;;) {
    // Stamp each attempt, not the start of the wait: a lock won after a long
    // wait must not be born already stale.
    record.startedAt = record.heartbeatAt = new Date().toISOString();
    if (tryCreate(file, record)) {
      const wonAt = Date.now();
      const timer = setInterval(() => {
        if (Date.now() - wonAt > maxHoldMs) {
          clearInterval(timer);
          return;
        }
        try {
          beat(file, record.token);
        } catch {
          // A failed beat (e.g. disk full) only ages the lock; it must never
          // throw from a timer and crash the MCP process.
        }
      }, heartbeatMs);
      timer.unref();
      held.set(record.token, { file, timer });
      return { holder: record, release: () => releaseIfOwned(file, record.token) };
    }

    const raw = readRaw(file);
    if (raw === null) continue; // released between our attempt and the read
    const holder = parseHolder(raw, Date.now());
    if (isStale(holder, staleMs)) {
      takeOver(file, raw, staleMs);
      continue;
    }

    const waited = Date.now() - started;
    if (waited >= waitMs) throw busyError(holder, waited, file);
    await sleep(Math.min(pollMs, waitMs - waited));
  }
}

/** Run fn while holding the tab; the lock is released however fn ends. */
export async function withTabLock(tool, fn, opts = {}) {
  const lock = await acquireTabLock(tool, opts);
  try {
    return await fn();
  } finally {
    lock.release();
  }
}
