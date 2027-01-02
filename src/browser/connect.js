import { chromium } from 'playwright';
import path from 'path';
import fs from 'fs';
import { spawn } from 'child_process';
import { logger } from '../utils/logger.js';
import { get } from '../utils/config.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { takeScreenshot } from '../utils/screenshots.js';
import os from 'os';
import { getDefaultChromePath, getChromeProfileSourcePath } from '../utils/platform.js';

let browser = null;
let context = null;
let page = null;
let isConnected = false;

/** True for any page of Google Flow: flow.google.com (any path) or its labs.google entry URL. */
export function isFlowUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.hostname === 'flow.google.com') return true;
  return parsed.hostname === 'labs.google' && /^\/fx\/(?:[a-z-]+\/)?tools\/flow(?:\/|$)/.test(parsed.pathname);
}

/**
 * The tab to drive in a shared Chrome: a Flow tab inside a project first, then
 * any Flow tab. Null when no tab is on Flow. Every MCP process makes the same
 * choice from the same tab list, so they all land on the same tab.
 */
export function pickFlowPage(pages) {
  const flowPages = pages.filter((p) => isFlowUrl(p.url()));
  return flowPages.find((p) => p.url().includes('/project/')) || flowPages[0] || null;
}

export async function connectToBrowser(options = {}) {
  if (isConnected && page) {
    logger.info('Already connected to browser');
    return { browser, context, page };
  }

  const cdpPort = options.cdpPort || get('cdpPort', 9222);
  const cdpUrl = `http://127.0.0.1:${cdpPort}`;

  try {
    // Try connecting to existing Chrome instance via CDP
    logger.info('Attempting CDP connection', { url: cdpUrl });
    browser = await chromium.connectOverCDP(cdpUrl);
    logger.info('Connected via CDP');

    const contexts = browser.contexts();
    if (contexts.length > 0) {
      context = contexts[0];
    } else {
      context = await browser.newContext();
    }

    const pages = context.pages();
    page = pickFlowPage(pages) || pages[0] || await context.newPage();
    isConnected = true;
    logger.info('Browser connected successfully');
    return { browser, context, page };
  } catch (err) {
    logger.warn('CDP connection failed, will launch new browser', { error: err.message });
    return await launchNewBrowser(cdpPort, options);
  }
}

async function launchNewBrowser(cdpPort, options = {}) {
  const chromePath = options.chromePath || get('chromeExecutable') || getDefaultChromePath();
  const profileDir = options.profileDir || path.resolve(import.meta.dirname, '../../chrome-profile-kiara');

  if (!chromePath || !fs.existsSync(chromePath)) {
    throw new FlowError(ErrorCodes.PLAYWRIGHT_ERROR,
      `Chrome not found${chromePath ? ` at ${chromePath}` : ''}. Set "chromeExecutable" in config/flow.config.json to your Chrome install path.`);
  }

  const args = [
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    `--window-size=1920,1080`,
  ];

  if (get('headless', false)) {
    args.push('--headless=new');
  }

  // Kill any existing Chrome on this debugging port
  try {
    const existing = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
    await existing.close();
  } catch (e) {
    // No existing instance, that's fine
  }

  logger.info('Launching Chrome with Kiara profile', {
    chromePath,
    profileDir,
    cdpPort,
  });

  browser = await chromium.launch({
    executablePath: chromePath,
    args,
    headless: false,
  });

  context = browser.contexts()[0] || await browser.newContext();
  page = context.pages()[0] || await context.newPage();
  isConnected = true;

  logger.info('New browser launched successfully');
  return { browser, context, page };
}

/**
 * Directory for the copied Chrome profile, which holds live session cookies:
 * mkdtemp gives an unpredictable name and owner-only access.
 */
export function createTempProfileDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-kiara-cdp-'));
}

/** Stop a Chrome we launched and wait for it to exit, so it no longer writes its profile. */
async function stopChrome(child) {
  const running = () => child && child.pid && child.exitCode === null && child.signalCode === null;
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    if (!running()) return;
    child.kill(signal);
    for (let i = 0; i < 30 && running(); i += 1) await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * Launch Chrome DIRECTLY (not via Playwright) to avoid automation detection
 * (navigator.webdriver=false). Creates temp user-data-dir with Default cookies,
 * launches Chrome via shell, then connects Playwright via CDP.
 */
export async function launchChromeDirect(options = {}) {
  const chromePath = options.chromePath || get('chromeExecutable') || getDefaultChromePath();
  const cdpPort = options.cdpPort || get('cdpPort', 9222);
  const headless = options.headless ?? get('headless', false);
  const profileSource = options.profileSource
    || (get('chromeUserDataDir') && path.join(get('chromeUserDataDir'), get('chromeProfile', 'Default')))
    || getChromeProfileSourcePath(get('chromeProfile', 'Default'));

  if (isConnected && page) {
    logger.info('Already connected, reusing browser');
    return { browser, context, page };
  }

  if (!chromePath || !fs.existsSync(chromePath)) {
    throw new FlowError(ErrorCodes.PLAYWRIGHT_ERROR,
      `Chrome not found${chromePath ? ` at ${chromePath}` : ''}. Set "chromeExecutable" in config/flow.config.json to your Chrome install path.`);
  }

  const tempDir = createTempProfileDir();
  let chromeProcess = null;

  try {
    // "Local State" lives alongside the profile folder, inside the Chrome
    // "User Data" directory (e.g. "User Data/Local State", "User Data/Default").
    const localStateSrc = path.join(path.dirname(profileSource), 'Local State');
    if (fs.existsSync(profileSource)) {
      fs.cpSync(profileSource, path.join(tempDir, get('chromeProfile', 'Default')), { recursive: true });
    }
    if (fs.existsSync(localStateSrc)) {
      fs.cpSync(localStateSrc, path.join(tempDir, 'Local State'));
    } else {
      fs.writeFileSync(path.join(tempDir, 'Local State'), JSON.stringify({ profile: { info_cache: {} } }));
    }

    logger.info('Temp profile created with cookies', { tempDir });

    try {
      const existing = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
      await existing.close();
      await new Promise(r => setTimeout(r, 1000));
    } catch { }

    const args = [
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${tempDir}`,
      `--profile-directory=${get('chromeProfile', 'Default')}`,
      '--no-first-run', '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1920,1080',
    ];
    if (headless) args.push('--headless=new');

    logger.info('Launching Chrome directly', { chromePath, cdpPort, headless });

    chromeProcess = spawn(chromePath, args, { stdio: 'ignore', detached: true });
    // Without a listener, a spawn error would crash the whole server.
    let launchError = null;
    chromeProcess.once('error', (err) => { launchError = err.message; });
    chromeProcess.once('exit', (code) => { if (code) launchError = `it exited with code ${code}`; });
    chromeProcess.unref();
    global.__chromeProcess = chromeProcess;

    const cdpUrl = `http://127.0.0.1:${cdpPort}`;
    let attempts = 0;
    while (attempts < 20) {
      try {
        const resp = await fetch(`${cdpUrl}/json/version`);
        if (resp.ok) break;
      } catch { }
      await new Promise(r => setTimeout(r, 1000));
      attempts++;
      if (launchError) {
        throw new FlowError(ErrorCodes.PLAYWRIGHT_ERROR, `Chrome could not be started from ${chromePath}: ${launchError}`);
      }
    }
    if (attempts >= 20) {
      throw new FlowError(ErrorCodes.PLAYWRIGHT_ERROR, 'Chrome CDP failed to start in time');
    }

    browser = await chromium.connectOverCDP(cdpUrl);
    context = browser.contexts()[0];
    page = context.pages()[0] || await context.newPage();
    isConnected = true;
    global.__chromeTempDir = tempDir;

    logger.info('Chrome direct + CDP connected', { webdriver: await page.evaluate(() => navigator.webdriver) });
    return { browser, context, page };
  } catch (err) {
    // Never leave a copy of the session cookies, or its Chrome, behind.
    await stopChrome(chromeProcess);
    global.__chromeProcess = null;
    global.__chromeTempDir = null;
    browser = null;
    context = null;
    page = null;
    isConnected = false;
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (cleanupErr) {
      logger.error('Could not delete the copied Chrome profile; delete it by hand, it holds session cookies', { tempDir, error: cleanupErr.message });
    }
    throw err;
  }
}

export async function closeBrowser() {
  if (global.__chromeProcess) {
    try { global.__chromeProcess.kill(); } catch (e) { }
    global.__chromeProcess = null;
  }
  if (global.__chromeTempDir) {
    try { fs.rmSync(global.__chromeTempDir, { recursive: true, force: true }); }
    catch (e) { logger.warn('Temp cleanup failed', { error: e.message }); }
    global.__chromeTempDir = null;
  }
  if (browser) {
    try {
      await browser.close();
    } catch (err) {
      logger.warn('Error closing browser', { error: err.message });
    }
  }
  browser = null;
  context = null;
  page = null;
  isConnected = false;
  logger.info('Browser disconnected');
}

export function getPage() {
  if (!page) {
    throw new FlowError(ErrorCodes.BROWSER_NOT_CONNECTED, 'Browser not connected. Call connectToBrowser() first.');
  }
  return page;
}

export function getContext() {
  return context;
}

export function isBrowserConnected() {
  return isConnected;
}

export function setPage(newPage) {
  page = newPage;
}

export function getBrowser() {
  return browser;
}

export function setBrowser(b) {
  browser = b;
}

export function setConnected(connected) {
  isConnected = connected;
}

export function setContext(ctx) {
  context = ctx;
}
