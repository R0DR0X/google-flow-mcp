import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  acquireTabLock,
  withTabLock,
  readTabLock,
  tabLockPath,
  toolNeedsTab,
} from '../src/queue/tab-lock.js';

const LOCK_MODULE = pathToFileURL(path.resolve(import.meta.dirname, '../src/queue/tab-lock.js')).href;

function tempLockFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-tab-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'locks', 'flow-tab.lock');
}

function writeHolder(file, holder) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(holder));
}

// A pid that existed and has exited: nothing can still be holding the tab.
function deadPid() {
  return spawnSync(process.execPath, ['-e', '']).pid;
}

test('the lock lives under the flow home', () => {
  assert.equal(tabLockPath('/srv/flow'), path.join('/srv/flow', 'locks', 'flow-tab.lock'));
});

test('a held lock is exclusive and records pid, tool and start time', async (t) => {
  const file = tempLockFile(t);
  const first = await acquireTabLock('flow_generate_image', { file, waitMs: 0 });

  const holder = readTabLock(file);
  assert.equal(holder.pid, process.pid);
  assert.equal(holder.tool, 'flow_generate_image');
  assert.ok(Date.parse(holder.startedAt) <= Date.now());

  await assert.rejects(
    acquireTabLock('flow_status', { file, waitMs: 0 }),
    (err) => err.code === 'JOB_IN_PROGRESS',
  );
  // The loser must not have disturbed the winner's record.
  assert.equal(readTabLock(file).tool, 'flow_generate_image');

  first.release();
  assert.equal(fs.existsSync(file), false);
  const second = await acquireTabLock('flow_status', { file, waitMs: 0 });
  assert.equal(readTabLock(file).tool, 'flow_status');
  second.release();
});

test('the lock is released when the tool throws', async (t) => {
  const file = tempLockFile(t);
  await assert.rejects(
    withTabLock('flow_generate_video', async () => { throw new Error('boom'); }, { file, waitMs: 0 }),
    /boom/,
  );
  assert.equal(fs.existsSync(file), false);

  const result = await withTabLock('flow_status', async () => 'ok', { file, waitMs: 0 });
  assert.equal(result, 'ok');
  assert.equal(fs.existsSync(file), false);
});

test('a lock held by a dead pid is taken over at once', async (t) => {
  const file = tempLockFile(t);
  writeHolder(file, { pid: deadPid(), tool: 'flow_generate_image', startedAt: new Date().toISOString(), token: 'dead' });

  const lock = await acquireTabLock('flow_status', { file, waitMs: 0 });
  const holder = readTabLock(file);
  assert.equal(holder.pid, process.pid);
  assert.equal(holder.tool, 'flow_status');
  lock.release();
});

test('a lock older than the stale age is taken over even if its pid lives', async (t) => {
  const file = tempLockFile(t);
  const old = new Date(Date.now() - 10_000).toISOString();
  writeHolder(file, { pid: process.pid, tool: 'flow_generate_video', startedAt: old, token: 'old' });

  const lock = await acquireTabLock('flow_status', { file, waitMs: 0, staleMs: 5_000 });
  assert.equal(readTabLock(file).tool, 'flow_status');
  lock.release();
});

test('a fresh lock with a live pid is not stale', async (t) => {
  const file = tempLockFile(t);
  const recent = new Date(Date.now() - 1_000).toISOString();
  writeHolder(file, { pid: process.pid, tool: 'flow_generate_video', startedAt: recent, token: 'live' });

  await assert.rejects(acquireTabLock('flow_status', { file, waitMs: 0, staleMs: 5_000 }), { code: 'JOB_IN_PROGRESS' });
  assert.equal(readTabLock(file).token, 'live');
});

test('contention waits, then fails naming the holder tool, pid and age', async (t) => {
  const file = tempLockFile(t);
  const startedAt = new Date(Date.now() - 42_000).toISOString();
  writeHolder(file, { pid: process.pid, tool: 'flow_generate_image', startedAt, token: 'busy' });

  const before = Date.now();
  await assert.rejects(
    acquireTabLock('flow_status', { file, waitMs: 300, pollMs: 50, staleMs: 600_000 }),
    (err) => {
      assert.equal(err.code, 'JOB_IN_PROGRESS');
      assert.match(err.message, /flow_generate_image/);
      assert.match(err.message, new RegExp(`pid ${process.pid}`));
      assert.match(err.message, /4[2-3]s/);
      assert.match(err.message, /[Rr]etry/);
      assert.equal(err.details.holder.tool, 'flow_generate_image');
      assert.equal(err.details.holder.pid, process.pid);
      return true;
    },
  );
  assert.ok(Date.now() - before >= 300, 'it waited before failing');
  assert.equal(readTabLock(file).token, 'busy', 'the holder keeps its lock');
});

test('a waiter gets the lock once the holder releases it', async (t) => {
  const file = tempLockFile(t);
  const first = await acquireTabLock('flow_generate_image', { file, waitMs: 0 });
  setTimeout(() => first.release(), 150);

  const second = await acquireTabLock('flow_status', { file, waitMs: 2_000, pollMs: 25 });
  assert.equal(readTabLock(file).tool, 'flow_status');
  second.release();
});

test('release never deletes a lock that was taken over by someone else', async (t) => {
  const file = tempLockFile(t);
  const mine = await acquireTabLock('flow_generate_video', { file, waitMs: 0 });
  writeHolder(file, { pid: process.pid, tool: 'flow_status', startedAt: new Date().toISOString(), token: 'other' });

  mine.release();
  assert.equal(readTabLock(file).token, 'other');
});

test('no lock file reads as no holder', (t) => {
  assert.equal(readTabLock(tempLockFile(t)), null);
});

test('only tools that drive the page need the tab', () => {
  for (const name of ['flow_compile_video_prompt', 'flow_queue_status', 'flow_queue_reset', 'flow_disconnect']) {
    assert.equal(toolNeedsTab(name), false, name);
  }
  for (const name of ['flow_connect', 'flow_status', 'flow_account_check', 'flow_generate_image', 'flow_generate_video', 'flow_screenshot']) {
    assert.equal(toolNeedsTab(name), true, name);
  }
});

function runChild(env) {
  const code = `
    const { acquireTabLock } = await import(process.env.LOCK_MODULE);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleep(Math.max(0, Number(process.env.START_AT) - Date.now()));
    try {
      const lock = await acquireTabLock('child', {
        file: process.env.LOCK_FILE, waitMs: Number(process.env.WAIT_MS), pollMs: 20,
      });
      const t0 = Date.now();
      await sleep(Number(process.env.HOLD_MS));
      const t1 = Date.now();
      lock.release();
      console.log(JSON.stringify({ ok: true, t0, t1 }));
    } catch (err) {
      console.log(JSON.stringify({ ok: false, code: err.code }));
    }
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
      env: { ...process.env, LOCK_MODULE, ...env },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('exit', () => {
      try { resolve(JSON.parse(out.trim().split('\n').pop())); } catch (e) { reject(new Error(`bad child output: ${out}`)); }
    });
  });
}

test('two processes racing for the tab never hold it at the same time', async (t) => {
  const file = tempLockFile(t);
  const env = { LOCK_FILE: file, START_AT: String(Date.now() + 600), HOLD_MS: '300', WAIT_MS: '5000' };
  const [a, b] = await Promise.all([runChild(env), runChild(env)]);

  assert.ok(a.ok && b.ok, `both eventually ran: ${JSON.stringify([a, b])}`);
  const [early, late] = a.t0 <= b.t0 ? [a, b] : [b, a];
  assert.ok(late.t0 >= early.t1, `held one at a time: ${JSON.stringify([early, late])}`);
  assert.equal(fs.existsSync(file), false);
});

test('two processes with no wait: exactly one wins, the other gets JOB_IN_PROGRESS', async (t) => {
  const file = tempLockFile(t);
  const env = { LOCK_FILE: file, START_AT: String(Date.now() + 600), HOLD_MS: '800', WAIT_MS: '0' };
  const results = await Promise.all([runChild(env), runChild(env)]);

  assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
  assert.deepEqual(results.filter((r) => !r.ok).map((r) => r.code), ['JOB_IN_PROGRESS']);
});

// Wrap fs calls so a test can run other acquirers at the exact moments a
// takeover used to be vulnerable. Everything here runs synchronously, so the
// interleaving is deterministic.
function interleave(hooks) {
  const real = {};
  for (const name of Object.keys(hooks)) {
    real[name] = fs[name];
    fs[name] = function wrapped(...args) {
      const result = real[name].apply(fs, args);
      hooks[name](...args);
      return result;
    };
  }
  return () => Object.assign(fs, real);
}

test('a stale takeover racing a fresh holder never leaves two holders', async (t) => {
  const file = tempLockFile(t);
  const staleToken = 'stale-holder';
  writeHolder(file, { pid: deadPid(), tool: 'flow_generate_video', startedAt: new Date().toISOString(), token: staleToken });

  const acquirers = [];
  let actor = 'A';
  let readStale = false;
  const usedFresh = new Set();
  const run = (name, tool) => {
    const prev = actor;
    actor = name;
    try {
      acquirers.push(acquireTabLock(tool, { file, waitMs: 0 }));
    } finally {
      actor = prev;
    }
  };
  // Whenever A or B leaves the lock slot empty, a fresh caller grabs it.
  const freshCallerOnEmptySlot = () => {
    if (actor === 'A' || actor === 'B') {
      if (!usedFresh.has(actor) && !fs.existsSync(file)) {
        usedFresh.add(actor);
        run(`C-after-${actor}`, `fresh_after_${actor}`);
      }
    }
  };

  const restore = interleave({
    // A has just read the stale lock: B takes it over before A acts.
    readFileSync: (target) => {
      if (actor === 'A' && !readStale && target === file) {
        readStale = true;
        run('B', 'stale_taker_b');
      }
    },
    renameSync: freshCallerOnEmptySlot,
    rmSync: freshCallerOnEmptySlot,
    unlinkSync: freshCallerOnEmptySlot,
  });
  try {
    acquirers.unshift(acquireTabLock('stale_taker_a', { file, waitMs: 0 }));
  } finally {
    restore();
  }

  const results = await Promise.allSettled(acquirers);
  const holders = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  for (const r of results.filter((x) => x.status === 'rejected')) assert.equal(r.reason.code, 'JOB_IN_PROGRESS');

  assert.ok(readStale, 'the race was driven');
  assert.equal(holders.length, 1, `exactly one holder: ${holders.map((h) => h.holder.tool)}`);
  assert.equal(readTabLock(file).token, holders[0].holder.token, 'the file names the one holder');

  holders[0].release();
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [], 'no orphaned lock, mutex or aside file');
});

test('a holder that keeps beating is never taken over by age while alive', async (t) => {
  const file = tempLockFile(t);
  const lock = await acquireTabLock('flow_generate_video', { file, waitMs: 0, heartbeatMs: 40, staleMs: 300 });
  await new Promise((r) => setTimeout(r, 700));

  const holder = readTabLock(file);
  assert.ok(Date.parse(holder.heartbeatAt) > Date.parse(holder.startedAt), 'heartbeatAt moves forward');
  await assert.rejects(
    acquireTabLock('flow_status', { file, waitMs: 0, staleMs: 300 }),
    (err) => {
      assert.equal(err.code, 'JOB_IN_PROGRESS');
      // The message still reports how long the holder has had the tab.
      assert.ok(err.details.holder.ageMs >= 700, `age from start: ${err.details.holder.ageMs}`);
      return true;
    },
  );
  assert.equal(readTabLock(file).token, lock.holder.token);

  lock.release();
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(fs.existsSync(file), false, 'the heartbeat stops with the release');
});

test('a live holder whose heartbeat stopped is taken over once it is stale', async (t) => {
  const file = tempLockFile(t);
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  const heartbeatAt = new Date(Date.now() - 10_000).toISOString();
  writeHolder(file, { pid: process.pid, tool: 'flow_generate_video', startedAt, heartbeatAt, token: 'silent' });

  const lock = await acquireTabLock('flow_status', { file, waitMs: 0, staleMs: 5_000 });
  assert.equal(readTabLock(file).tool, 'flow_status');
  lock.release();
});

test('a recent heartbeat keeps an old holder from being taken over', async (t) => {
  const file = tempLockFile(t);
  const startedAt = new Date(Date.now() - 15 * 60_000).toISOString();
  const heartbeatAt = new Date(Date.now() - 1_000).toISOString();
  writeHolder(file, { pid: process.pid, tool: 'flow_generate_video', startedAt, heartbeatAt, token: 'long-video' });

  await assert.rejects(acquireTabLock('flow_status', { file, waitMs: 0, staleMs: 120_000 }), { code: 'JOB_IN_PROGRESS' });
  assert.equal(readTabLock(file).token, 'long-video');
});

test('six processes racing over a stale lock: exactly one wins and nothing is left behind', async (t) => {
  const file = tempLockFile(t);
  writeHolder(file, { pid: deadPid(), tool: 'flow_generate_video', startedAt: new Date().toISOString(), token: 'dead' });
  const env = { LOCK_FILE: file, START_AT: String(Date.now() + 800), HOLD_MS: '600', WAIT_MS: '0' };
  const results = await Promise.all(Array.from({ length: 6 }, () => runChild(env)));

  assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
  assert.ok(results.filter((r) => !r.ok).every((r) => r.code === 'JOB_IN_PROGRESS'), JSON.stringify(results));
  assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
});

test('six processes waiting for the tab hold it one at a time', async (t) => {
  const file = tempLockFile(t);
  writeHolder(file, { pid: deadPid(), tool: 'flow_generate_video', startedAt: new Date().toISOString(), token: 'dead' });
  const env = { LOCK_FILE: file, START_AT: String(Date.now() + 800), HOLD_MS: '120', WAIT_MS: '15000' };
  const results = await Promise.all(Array.from({ length: 6 }, () => runChild(env)));

  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
  const spans = results.sort((a, b) => a.t0 - b.t0);
  for (let i = 1; i < spans.length; i += 1) {
    assert.ok(spans[i].t0 >= spans[i - 1].t1, `overlap: ${JSON.stringify(spans)}`);
  }
  assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
});

test('a mutex and recovery claim left by a dead process do not block takeovers', async (t) => {
  const file = tempLockFile(t);
  const dead = deadPid();
  writeHolder(file, { pid: dead, tool: 'flow_generate_video', startedAt: new Date().toISOString(), token: 'dead' });
  const mutex = { pid: dead, startedAt: new Date().toISOString(), token: 'dead-mutex' };
  writeHolder(`${file}.mutex`, mutex);
  const claimName = `${file}.mutex.claim.${(await import('node:crypto')).createHash('sha1').update(JSON.stringify(mutex)).digest('hex').slice(0, 12)}`;
  writeHolder(claimName, { pid: dead, startedAt: new Date().toISOString(), token: 'dead-claim' });

  const lock = await acquireTabLock('flow_status', { file, waitMs: 3_000, pollMs: 20 });
  assert.equal(readTabLock(file).tool, 'flow_status');
  lock.release();
  assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
});

test('a lock won after a long wait is fresh, not already stale', async (t) => {
  const file = tempLockFile(t);
  const first = await acquireTabLock('flow_generate_video', { file, waitMs: 0, staleMs: 300, heartbeatMs: 50 });
  setTimeout(() => first.release(), 600);
  const second = await acquireTabLock('flow_status', { file, waitMs: 2_000, pollMs: 20, staleMs: 300, heartbeatMs: 10_000 });
  await assert.rejects(acquireTabLock('flow_screenshot', { file, waitMs: 0, staleMs: 300 }), { code: 'JOB_IN_PROGRESS' });
  assert.equal(readTabLock(file).token, second.holder.token);
  second.release();
});

test('a holder whose call never settles stops beating after maxHoldMs', async (t) => {
  const file = tempLockFile(t);
  await acquireTabLock('flow_generate_video', { file, waitMs: 0, staleMs: 300, heartbeatMs: 50, maxHoldMs: 400 });
  await new Promise((r) => setTimeout(r, 1_000));
  const lock = await acquireTabLock('flow_status', { file, waitMs: 0, staleMs: 300 });
  assert.equal(readTabLock(file).tool, 'flow_status');
  lock.release();
});

test('a heartbeat that fails to write does not crash the process', async (t) => {
  const file = tempLockFile(t);
  const lock = await acquireTabLock('flow_generate_video', { file, waitMs: 0, staleMs: 5_000, heartbeatMs: 30 });
  const realWrite = fs.writeFileSync;
  t.after(() => { fs.writeFileSync = realWrite; });
  fs.writeFileSync = (target, ...rest) => {
    if (String(target).endsWith('.beat')) throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' });
    return realWrite(target, ...rest);
  };
  await new Promise((r) => setTimeout(r, 150));
  fs.writeFileSync = realWrite;
  assert.equal(readTabLock(file).token, lock.holder.token);
  lock.release();
});
