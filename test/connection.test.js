import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { isFlowUrl, pickFlowPage, setPage, setConnected } from '../src/browser/connect.js';
import { navigateToFlow } from '../src/browser/launch-profile.js';
import { verifyAccount, extractAccountEmail } from '../src/browser/account-check.js';
import { handleFlowStatus } from '../src/tools/flow-status.js';
import { get } from '../src/utils/config.js';

const SERVER = path.resolve(import.meta.dirname, '../src/index.js');
const PROJECT_URL = 'https://flow.google.com/project/32ba7818-ab9a-4f2b-92f1-1c3a88f0f638';
const EXPECTED = get('expectedAccount', 'your-email@gmail.com');

function fakePage(url, { labels = [], title = 'Google Flow' } = {}) {
  const calls = { goto: [] };
  return {
    calls,
    url: () => url,
    title: async () => title,
    goto: async (target) => { calls.goto.push(target); url = 'https://flow.google.com/'; },
    waitForTimeout: async () => {},
    evaluate: async () => labels,
    screenshot: async () => { throw new Error('no screenshots in unit tests'); },
  };
}

// ─── which tab to use ───────────────────────────────────────────────────────

test('any flow.google.com path is a Flow tab; other sites are not', () => {
  assert.equal(isFlowUrl(PROJECT_URL), true);
  assert.equal(isFlowUrl('https://flow.google.com/'), true);
  assert.equal(isFlowUrl('https://flow.google.com/project/abc/character/def'), true);
  assert.equal(isFlowUrl('https://labs.google/fx/tools/flow'), true);
  assert.equal(isFlowUrl('https://accounts.google.com/signin'), false);
  assert.equal(isFlowUrl('https://evilflow.google.com.example.org/'), false);
  assert.equal(isFlowUrl('about:blank'), false);
  assert.equal(isFlowUrl(''), false);
});

test('the shared Chrome\'s Flow tab is picked over other tabs, preferring one inside a project', () => {
  const blank = fakePage('about:blank');
  const home = fakePage('https://flow.google.com/');
  const project = fakePage(PROJECT_URL);
  assert.equal(pickFlowPage([blank, home, project]), project);
  assert.equal(pickFlowPage([blank, home]), home);
  assert.equal(pickFlowPage([blank]), null);
  assert.equal(pickFlowPage([]), null);
});

test('connecting never navigates a tab that is already on Flow', async () => {
  const page = fakePage(PROJECT_URL);
  const result = await navigateToFlow(page);
  assert.deepEqual(page.calls.goto, []);
  assert.equal(result.authenticated, true);
  assert.equal(result.url, PROJECT_URL);
});

test('connecting opens Flow home when the tab is not on Flow', async () => {
  const page = fakePage('about:blank');
  await navigateToFlow(page);
  assert.equal(page.calls.goto.length, 1);
});

// ─── account ────────────────────────────────────────────────────────────────

const chipLabel = (email) => `Cuenta de Google: Some Name (${email}), Membresía de Google`;

test('the signed-in email is read from the account control\'s aria-label', () => {
  assert.equal(extractAccountEmail(['Buscar', chipLabel('someone@gmail.com')]), 'someone@gmail.com');
  assert.equal(extractAccountEmail(['Google Account: A B (a.b@example.com)']), 'a.b@example.com');
  assert.equal(extractAccountEmail(['Buscar', 'Más opciones']), null);
});

test('account check is "verified" only when the signed-in email matches', async () => {
  const page = fakePage(PROJECT_URL, { labels: [chipLabel('Person@Example.com')] });
  const result = await verifyAccount(page, 'person@example.com');
  assert.deepEqual(result, { verified: true, account: 'Person@Example.com', method: 'verified' });
});

test('account check rejects a different signed-in account', async () => {
  const page = fakePage(PROJECT_URL, { labels: [chipLabel('intruder@gmail.com')] });
  await assert.rejects(verifyAccount(page, 'person@example.com'), (err) => {
    assert.equal(err.code, 'WRONG_GOOGLE_ACCOUNT');
    assert.match(err.message, /person@example\.com/);
    assert.match(err.message, /intruder@gmail\.com/);
    return true;
  });
});

test('account check never claims success when no account is visible', async () => {
  const page = fakePage(PROJECT_URL, { labels: [] });
  const result = await verifyAccount(page, 'person@example.com');
  assert.equal(result.verified, false);
  assert.equal(result.account, null);
  assert.notEqual(result.method, 'verified');
  assert.notEqual(result.method, 'assumed');
});

// ─── status ─────────────────────────────────────────────────────────────────

test('flow_status reports Flow accessible on flow.google.com, with the account', async (t) => {
  const page = fakePage(PROJECT_URL, { labels: [chipLabel(EXPECTED)] });
  setPage(page);
  setConnected(true);
  t.after(() => { setConnected(false); setPage(null); });

  const status = await handleFlowStatus({});
  assert.equal(status.browser, true);
  assert.equal(status.flowAccessible, true);
  assert.equal(status.currentUrl, PROJECT_URL);
  assert.equal(status.account, EXPECTED);
  assert.equal(status.accountMatches, true);
  assert.deepEqual(page.calls.goto, []);
});

// ─── MCP dispatch (real server over stdio, no Chrome reachable) ─────────────

async function startServer(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-mcp-home-'));
  fs.mkdirSync(path.join(home, 'config'));
  fs.writeFileSync(path.join(home, 'config', 'flow.config.json'), JSON.stringify({
    flowHome: home,
    // Any attempt to launch or attach to Chrome fails fast and visibly.
    chromeExecutable: path.join(home, 'no-such-chrome'),
    cdpPort: 1,
    jobTimeoutMs: 600000,
    tabLockWaitMs: 300,
  }));
  const client = new Client({ name: 'unit', version: '0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: { ...process.env, FLOW_HOME: home },
    stderr: 'ignore',
  }));
  t.after(async () => {
    await client.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    return { isError: res.isError ?? false, body: JSON.parse(res.content[0].text) };
  };
  return { home, call };
}

test('pure tools answer without touching a browser', async (t) => {
  const { call } = await startServer(t);

  const compiled = await call('flow_compile_video_prompt', {
    mode: 'ugc',
    subject: 'a woman in her late twenties',
    action: 'she lifts the serum bottle into frame',
    context: 'a sunlit bedroom',
    product: 'a frosted glass serum bottle',
    duration: 8,
  });
  assert.equal(compiled.isError, false, JSON.stringify(compiled.body));
  assert.equal(typeof compiled.body.prompt, 'string');

  const queue = await call('flow_queue_status', { history_limit: 3 });
  assert.equal(queue.isError, false);
  assert.ok(Array.isArray(queue.body.history));

  const reset = await call('flow_queue_reset');
  assert.equal(reset.isError, false);
  assert.equal(reset.body.status, 'success');

  const disconnect = await call('flow_disconnect');
  assert.equal(disconnect.isError, false);
  assert.equal(disconnect.body.status, 'disconnected');
});

test('flow_status with no reachable Chrome reports browser false without failing', async (t) => {
  const { call } = await startServer(t);
  const status = await call('flow_status');
  assert.equal(status.isError, false, JSON.stringify(status.body));
  assert.equal(status.body.browser, false);
});

test('a tab tool waits for another process\'s lock, then fails naming the holder', async (t) => {
  const { home, call } = await startServer(t);
  const lockFile = path.join(home, 'locks', 'flow-tab.lock');
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.writeFileSync(lockFile, JSON.stringify({
    pid: process.pid,
    tool: 'flow_generate_image',
    startedAt: new Date(Date.now() - 5000).toISOString(),
    token: 'other-process',
  }));

  const res = await call('flow_screenshot');
  assert.equal(res.isError, true);
  assert.equal(res.body.errorCode, 'JOB_IN_PROGRESS');
  assert.match(res.body.message, /flow_generate_image/);
  assert.match(res.body.message, new RegExp(`pid ${process.pid}`));
  assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf-8')).token, 'other-process');

  // flow_queue_status shows who holds the tab, without waiting for it.
  const queue = await call('flow_queue_status');
  assert.equal(queue.isError, false);
  assert.equal(queue.body.tabLock.tool, 'flow_generate_image');
  assert.equal(queue.body.tabLock.pid, process.pid);
});
