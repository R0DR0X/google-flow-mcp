import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { handleDownloadLatest } from '../src/tools/download-latest.js';
import { handleDiscoverUi } from '../src/tools/discover-ui.js';
import { handleGenerateImage } from '../src/tools/generate-image.js';
import { handleGenerateVideo } from '../src/tools/generate-video.js';
import { handleCreateCharacter } from '../src/tools/create-character.js';
import { handleUseGridArchitect } from '../src/tools/grid-architect.js';
import { screenshotFilename } from '../src/utils/screenshots.js';
import { loadCharacterFile } from '../src/characters/character-rules.js';
import { createTempProfileDir, setPage, setContext } from '../src/browser/connect.js';

const REPO = path.resolve(import.meta.dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-security-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

afterEach(() => {
  setPage(null);
  setContext(null);
});

/** A page that records navigations and fails on anything else it is asked. */
function recordingPage() {
  const gotos = [];
  return {
    gotos,
    url: () => 'https://flow.google.com/',
    goto: async (to) => { gotos.push(to); throw new Error('navigated'); },
    screenshot: async () => {},
  };
}

function recordingContext(respond = () => ({ status: 404 })) {
  const requested = [];
  return {
    requested,
    request: {
      get: async (u, options) => {
        requested.push(u);
        assert.equal(options.maxRedirects, 0, 'redirects are followed by us, one checked hop at a time');
        const r = respond(u);
        return {
          ok: () => r.status === 200,
          status: () => r.status,
          headers: () => ({ 'content-type': r.type || '', ...(r.location ? { location: r.location } : {}) }),
          body: async () => Buffer.from('x'),
        };
      },
    },
  };
}

// ─── flow_download_latest: session cookies only go to Flow's media hosts ───

for (const url of [
  'https://mail.google.com/mail/u/0/',
  'https://accounts.google.com/',
  'http://127.0.0.1:9222/json',
  'http://169.254.169.254/latest/meta-data/',
  'http://flow.google.com/asb/x',
  'https://flow.google.com.evil.example/asb/x',
  'https://flow.google.com:8443/asb/x',
  'https://user:pw@flow.google.com/asb/x',
  'https://evilgoogleusercontent.com/x',
  'file:///etc/passwd',
  'not a url',
]) {
  test(`download refuses ${url} without requesting anything`, async () => {
    setPage(recordingPage());
    const context = recordingContext();
    setContext(context);
    await assert.rejects(
      handleDownloadLatest({ urls: [url] }),
      (err) => err.code === 'DOWNLOAD_FAILED' && /only https media URLs served by Google Flow/.test(err.message),
    );
    assert.deepEqual(context.requested, []);
  });
}

test('download still requests every host Flow serves media from', async () => {
  setPage(recordingPage());
  const context = recordingContext();
  setContext(context);
  const urls = [
    'https://flow.google.com/asb/VIDEO=mm,22,15',
    'https://flow-content.google/video/u?Expires=1',
    'https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=u',
    'https://lh3.googleusercontent.com/abc=s0',
    'https://storage.googleapis.com/bucket/v.mp4',
  ];
  await assert.rejects(handleDownloadLatest({ urls }), /None of the 5 URL\(s\) could be fetched/);
  assert.deepEqual(context.requested, urls);
});

test('download does not save a web page or JSON answered in place of media', async () => {
  setPage(recordingPage());
  setContext(recordingContext(() => ({ status: 200, type: 'text/html; charset=utf-8' })));
  await assert.rejects(
    handleDownloadLatest({ urls: ['https://flow-content.google/image/u'] }),
    (err) => err.code === 'DOWNLOAD_FAILED' && /text\/html/.test(err.message),
  );
});

test('one refused URL does not stop the others, which may be paid videos', async () => {
  setPage(recordingPage());
  const context = recordingContext();
  setContext(context);
  const good = 'https://flow-content.google/video/paid';
  await assert.rejects(handleDownloadLatest({ urls: ['https://evil.example/x', good] }), /None of the 2/);
  assert.deepEqual(context.requested, [good]);
});

test('a redirect is followed within Google and refused anywhere else', async () => {
  const start = 'https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=u';
  for (const [location, next] of [
    ['https://storage.googleapis.com/b/v.mp4', 'https://storage.googleapis.com/b/v.mp4'],
    ['https://r1---sn.googlevideo.com/v', 'https://r1---sn.googlevideo.com/v'],
    ['/fx/other', 'https://labs.google/fx/other'],
    ['http://127.0.0.1:9222/json', null],
    ['https://evil.example/x', null],
    ['https://notgoogle.com/x', null],
  ]) {
    setPage(recordingPage());
    const context = recordingContext((u) => (u === start ? { status: 302, location } : { status: 404 }));
    setContext(context);
    await assert.rejects(handleDownloadLatest({ urls: [start] }), (err) => err.code === 'DOWNLOAD_FAILED');
    assert.deepEqual(context.requested, next ? [start, next] : [start], location);
  }
});

test('a redirect loop ends', async () => {
  setPage(recordingPage());
  const url = 'https://flow.google.com/asb/loop';
  const context = recordingContext(() => ({ status: 302, location: url }));
  setContext(context);
  await assert.rejects(handleDownloadLatest({ urls: [url] }), (err) => err.code === 'DOWNLOAD_FAILED');
  assert.ok(context.requested.length <= 11);
});

// ─── flow_discover_ui: url opens Flow pages only ───────────────────────────

for (const url of ['https://mail.google.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'http://flow.google.com/', 'https://labs.google/other', 'https://flow.google.com:8443/']) {
  test(`discover_ui refuses to open ${url}`, async () => {
    const page = recordingPage();
    setPage(page);
    await assert.rejects(handleDiscoverUi({ page: 'main', url }), (err) => err.code === 'INVALID_PARAMS');
    assert.deepEqual(page.gotos, []);
  });
}

test('discover_ui still opens an exact Flow URL', async () => {
  const page = recordingPage();
  setPage(page);
  await assert.rejects(handleDiscoverUi({ page: 'main', url: 'https://flow.google.com/project/p/tools' }), /navigated/);
  assert.deepEqual(page.gotos, ['https://flow.google.com/project/p/tools']);
});

// ─── flow_screenshot: the name cannot leave the screenshots directory ──────

test('a screenshot name never escapes the screenshots directory', () => {
  for (const name of ['/../../../tmp/x', '../x', '..\\..\\x', 'a/b', 'a\0b']) {
    const file = screenshotFilename(name);
    assert.equal(path.basename(file), file, name);
    assert.doesNotMatch(file, /[\\/\0]/, name);
    assert.match(file, /\.png$/);
  }
  assert.ok(screenshotFilename('x'.repeat(5000)).length < 200);
  assert.match(screenshotFilename('discover-main'), /_discover-main\.png$/);
  assert.match(screenshotFilename(undefined), /_manual\.png$/);
});

// ─── reference images: only real images are uploaded ───────────────────────

const secret = path.join(scratch, 'id_rsa.png');
fs.writeFileSync(secret, '-----BEGIN OPENSSH PRIVATE KEY-----\n');
const folder = path.join(scratch, 'folder.png');
fs.mkdirSync(folder);

for (const [tool, call] of Object.entries({
  flow_generate_image: (p) => handleGenerateImage({ prompt: 'a mug', reference_images: [p] }),
  flow_generate_video: (p) => handleGenerateVideo({ prompt: 'a mug', reference_images: [p] }),
  flow_create_character: (p) => handleCreateCharacter({ name: 'A', description: 'b', reference_images: [p] }),
  flow_use_grid_architect: (p) => handleUseGridArchitect({ theme_prompt: 'x', references: [p] }),
})) {
  test(`${tool} refuses a reference that is not an image`, async () => {
    for (const file of [secret, folder]) {
      await assert.rejects(call(file), (err) => err.code === 'INVALID_PARAMS' && /not an? .*image/i.test(err.message), file);
    }
  });
}

test('the image formats Flow takes are recognised by content', async () => {
  const { isImageFile } = await import('../src/utils/image-file.js');
  const samples = {
    png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
    jpg: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]),
    gif: Buffer.from('GIF89a000000'),
    webp: Buffer.from('RIFF0000WEBPVP8 '),
    avif: Buffer.from('\0\0\0\x20ftypavif'),
    heic: Buffer.from('\0\0\0\x20ftypheic'),
  };
  for (const [ext, bytes] of Object.entries(samples)) {
    const file = path.join(scratch, `ok.${ext}`);
    fs.writeFileSync(file, bytes);
    assert.equal(isImageFile(file), true, ext);
  }
  const mp4 = path.join(scratch, 'clip.png');
  fs.writeFileSync(mp4, '\0\0\0\x20ftypisom');
  assert.equal(isImageFile(mp4), false);
  assert.equal(isImageFile(path.join(scratch, 'missing.png')), false);
});

test('importing a file that is not JSON never repeats its content', () => {
  const file = path.join(scratch, 'token.txt');
  fs.writeFileSync(file, 'SECRET_TOKEN=abc');
  assert.throws(() => loadCharacterFile(file), (err) => {
    assert.equal(err.code, 'INVALID_PARAMS');
    assert.match(err.message, /not valid JSON/);
    assert.doesNotMatch(JSON.stringify([err.message, err.details]), /SECRET/);
    return true;
  });
});

// ─── private files ─────────────────────────────────────────────────────────

const posix = { skip: process.platform === 'win32' };

test('the copied Chrome profile lives in an unpredictable, owner-only directory', posix, () => {
  const a = createTempProfileDir();
  const b = createTempProfileDir();
  try {
    assert.notEqual(a, b);
    assert.equal(fs.statSync(a).mode & 0o777, 0o700);
  } finally {
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(b, { recursive: true, force: true });
  }
});

/** Launch `chrome` as the browser in a child process with its own TMPDIR; what is left there, and the outcome. */
function failedLaunch(name, chrome, timeout) {
  const tmp = path.join(scratch, name);
  const profile = path.join(scratch, `${name}-profile`, 'Default');
  fs.mkdirSync(tmp);
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'Cookies'), 'session');
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import net from 'net';
    const srv = net.createServer().listen(0, '127.0.0.1');
    await new Promise((r) => srv.once('listening', r));
    const cdpPort = srv.address().port;
    await new Promise((r) => srv.close(r));
    const { launchChromeDirect } = await import(${JSON.stringify(path.join(REPO, 'src/browser/connect.js'))});
    try { await launchChromeDirect({ chromePath: ${JSON.stringify(chrome)}, cdpPort, profileSource: ${JSON.stringify(profile)} }); }
    catch (err) { console.log(err.code + '|' + err.message); }
  `], { env: { ...process.env, TMPDIR: tmp }, encoding: 'utf-8', timeout });
  return { run, left: fs.readdirSync(tmp).filter((f) => f.startsWith('chrome-kiara-cdp-')) };
}

test('a Chrome that cannot be executed is an error, not a crash, and leaves no cookies', posix, () => {
  const chrome = path.join(scratch, 'noexec');
  fs.writeFileSync(chrome, 'x', { mode: 0o600 });
  const { run, left } = failedLaunch('noexec-tmp', chrome, 15000);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^PLAYWRIGHT_ERROR\|.*could not be started/);
  assert.deepEqual(left, []);
});

test('a Chrome that exits at once fails promptly and leaves no cookies', posix, () => {
  const chrome = path.join(scratch, 'exits');
  fs.writeFileSync(chrome, '#!/bin/sh\nexit 3\n', { mode: 0o755 });
  const { run, left } = failedLaunch('exits-tmp', chrome, 40000);
  assert.match(run.stdout, /^PLAYWRIGHT_ERROR\|/);
  assert.deepEqual(left, []);
});

test('directories and files from an earlier version become owner-only', posix, async () => {
  const { ensurePrivateDir, writePrivateFile } = await import('../src/utils/private-files.js');
  const dir = path.join(scratch, 'old');
  fs.mkdirSync(dir);
  fs.chmodSync(dir, 0o775);
  const file = path.join(dir, 'f.json');
  fs.writeFileSync(file, 'old');
  fs.chmodSync(file, 0o664);
  ensurePrivateDir(dir);
  writePrivateFile(file, 'new');
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(file, 'utf-8'), 'new');
});

test('logs, which hold prompts and the account, are readable by the owner only', posix, () => {
  const dir = path.join(scratch, 'logs');
  const env = { ...process.env, FLOW_LOG_DIR: dir };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const { logger } = await import(${JSON.stringify(path.join(REPO, 'src/utils/logger.js'))}); logger.info('x');`,
  ], { env, encoding: 'utf-8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, fs.readdirSync(dir)[0])).mode & 0o777, 0o600);
});

// ─── shell scripts: config values are data, never code ─────────────────────

/** A copy of scripts/ with its own config and stubbed curl, lsof and kill. */
function scriptHome(name, config) {
  const home = path.join(scratch, name);
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.cpSync(path.join(REPO, 'scripts'), path.join(home, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(home, 'src'));
  fs.writeFileSync(path.join(home, 'src', 'index.js'), '');
  fs.writeFileSync(path.join(home, 'config', 'flow.config.json'), JSON.stringify(config));
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  const stub = (cmd, body) => fs.writeFileSync(path.join(bin, cmd), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return { home, stub, run: (script) => spawnSync('bash', [path.join(home, 'scripts', script)], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf-8', timeout: 30000,
  }) };
}

for (const script of ['start-browser.sh', 'start-mcp.sh']) {
  test(`${script} never executes text from flow.config.json`, posix, () => {
    const marker = path.join(scratch, `pwned-${script}`);
    const payload = `$(touch '${marker}')`;
    const s = scriptHome(`inject-${script}`, { chromeExecutable: payload, chromeProfile: payload, chromeUserDataDir: payload, cdpPort: payload });
    s.stub('curl', 'exit 1');
    s.stub('lsof', 'exit 1');
    const run = s.run(script);
    assert.equal(fs.existsSync(marker), false);
    assert.notEqual(run.status, 0, 'a cdpPort that is not a number is an error');
    assert.match(run.stderr, /cdpPort/);
  });
}

test('start-browser.sh passes configured values with spaces to Chrome untouched', posix, () => {
  const s = scriptHome('spaces', {});
  const args = path.join(scratch, 'chrome-args');
  const chrome = path.join(s.home, 'my chrome');
  fs.writeFileSync(chrome, `#!/bin/sh\nprintf '%s\\n' "$@" > '${args}'\ntouch '${args}.done'\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(s.home, 'config', 'flow.config.json'), JSON.stringify({
    chromeExecutable: chrome, chromeProfile: 'Profile 1', chromeUserDataDir: '/data/User "Data"', cdpPort: 9555,
  }));
  s.stub('lsof', 'exit 1');
  s.stub('curl', `test -e '${args}.done'`);
  const run = s.run('start-browser.sh');
  assert.equal(run.status, 0, run.stderr);
  const got = fs.readFileSync(args, 'utf-8').split('\n');
  for (const want of ['--user-data-dir=/data/User "Data"', '--profile-directory=Profile 1', '--remote-debugging-port=9555']) {
    assert.ok(got.includes(want), want);
  }
});

test('start-browser.sh never kills the process that holds the CDP port', posix, () => {
  const s = scriptHome('port', { chromeExecutable: process.execPath });
  const victim = path.join(scratch, 'killed');
  s.stub('lsof', 'echo 999999999');
  s.stub('curl', 'exit 1');
  s.stub('xargs', `touch '${victim}'`);
  const run = s.run('start-browser.sh');
  assert.equal(fs.existsSync(victim), false);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /in use/);
});

// ─── the tracked files hold no captured account ────────────────────────────

test('the tracked selectors map names no real account', () => {
  const map = fs.readFileSync(path.join(REPO, 'config', 'selectors.map.json'), 'utf-8');
  const emails = map.match(/[\w.+-]+@[\w-]+\.[a-z.]+/gi) || [];
  assert.deepEqual([...new Set(emails)].filter((e) => !e.endsWith('@example.com')), []);
});
