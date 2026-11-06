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
 * caller that has to give up can say which tool, pid and for how long.
 */

// Tools that never touch the page. Everything else holds the tab lock.
const TAB_FREE_TOOLS = new Set([
  'flow_compile_video_prompt',
  'flow_queue_status',
  'flow_queue_reset',
  'flow_disconnect',
]);

const DEFAULT_WAIT_MS = 20000;
const DEFAULT_STALE_MARGIN_MS = 60000;
const DEFAULT_POLL_MS = 250;

// Locks this process holds, so an exit mid-call does not strand the tab.
const held = new Map();
process.once('exit', () => {
  for (const [token, file] of held) releaseIfOwned(file, token);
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
    // A job may legitimately run for jobTimeoutMs; past that plus a margin,
    // its holder is presumed hung and the tab is taken back.
    staleMs: opts.staleMs ?? (get('jobTimeoutMs', 300000) + get('tabLockStaleMarginMs', DEFAULT_STALE_MARGIN_MS)),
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

function parseHolder(raw, now) {
  if (raw === null) return null;
  try {
    const holder = JSON.parse(raw);
    const startedAt = Date.parse(holder.startedAt);
    return { ...holder, ageMs: Number.isNaN(startedAt) ? null : Math.max(0, now - startedAt) };
  } catch {
    // The lock is linked into place fully written, so unreadable content is
    // debris, not a lock being created.
    return { pid: null, tool: 'unknown', startedAt: null, token: null, ageMs: null, corrupt: true };
  }
}

/** Who holds the tab right now, or null. Adds ageMs to the stored record. */
export function readTabLock(file = tabLockPath(), now = Date.now()) {
  return parseHolder(readRaw(file), now);
}

function isStale(holder, staleMs) {
  if (holder.corrupt) return true;
  if (!isProcessAlive(holder.pid)) return true;
  return holder.ageMs === null || holder.ageMs > staleMs;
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

// Move a stale lock out of the way. Two waiters can both judge the same lock
// stale; rename is atomic, so only one of them moves it. If what we moved is
// not the lock we judged (someone re-locked in between), put it back.
function takeOver(file, staleRaw) {
  const aside = `${file}.stale.${process.pid}.${crypto.randomUUID().slice(0, 8)}`;
  try {
    fs.renameSync(file, aside);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  if (readRaw(aside) !== staleRaw) {
    try { fs.linkSync(aside, file); } catch { /* a newer lock already took the slot */ }
  }
  fs.rmSync(aside, { force: true });
}

function releaseIfOwned(file, token) {
  held.delete(token);
  const holder = readTabLock(file);
  if (holder && holder.token === token) fs.rmSync(file, { force: true });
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
  const { file, waitMs, staleMs, pollMs } = settings(opts);
  const record = {
    pid: process.pid,
    tool,
    startedAt: new Date().toISOString(),
    token: crypto.randomUUID(),
  };
  const started = Date.now();

  for (;;) {
    if (tryCreate(file, record)) {
      held.set(record.token, file);
      return { holder: record, release: () => releaseIfOwned(file, record.token) };
    }

    const raw = readRaw(file);
    if (raw === null) continue; // released between our attempt and the read
    const holder = parseHolder(raw, Date.now());
    if (isStale(holder, staleMs)) {
      takeOver(file, raw);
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
