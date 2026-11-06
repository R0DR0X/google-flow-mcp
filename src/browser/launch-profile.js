import { chromium } from 'playwright';
import path from 'path';
import fs from 'fs';
import { logger } from '../utils/logger.js';
import { get } from '../utils/config.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { launchChromeDirect, setPage, setContext, setConnected, setBrowser, isBrowserConnected, isFlowUrl, pickFlowPage } from './connect.js';
import { getDefaultChromePath, getChromeProfileSourcePath } from '../utils/platform.js';

const CDP_PORT = get('cdpPort', 9222);
const FLOW_URL = get('flowUrl', 'https://labs.google/fx/tools/flow');

/**
 * Attach to the Chrome already listening on the CDP port, without launching
 * anything or navigating. The tab chosen is the one already on Flow, if any,
 * so another agent's project page is used as is. Throws if no Chrome answers.
 */
export async function attachToRunningChrome() {
  const existing = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
  const contexts = existing.contexts();
  const pages = contexts.flatMap((c) => c.pages());
  const pg = pickFlowPage(pages) || pages[0] || null;
  const ctx = pg ? pg.context() : contexts[0];
  setBrowser(existing);
  setContext(ctx);
  setConnected(true);
  const page = pg || await ctx.newPage();
  setPage(page);
  logger.info('Attached to running Chrome', { url: page.url().substring(0, 100) });
  return { browser: existing, context: ctx, page };
}

export async function launchKiaraProfile(headless = false) {
  if (isBrowserConnected()) {
    logger.info('Browser already connected, reusing');
    return { success: true, message: 'Already connected' };
  }

  const chromePath = get('chromeExecutable') || getDefaultChromePath();
  const profileName = get('chromeProfile', 'Default');
  const profileSource = (get('chromeUserDataDir') && path.join(get('chromeUserDataDir'), profileName))
    || getChromeProfileSourcePath(profileName);

  if (!chromePath || !fs.existsSync(chromePath)) {
    throw new FlowError(ErrorCodes.CONFIG_ERROR,
      `Chrome not found${chromePath ? ` at ${chromePath}` : ''}. Set "chromeExecutable" in config/flow.config.json to your Chrome install path.`);
  }

  if (!fs.existsSync(profileSource)) {
    throw new FlowError(ErrorCodes.CONFIG_ERROR,
      `Chrome profile "${profileName}" not found at ${profileSource}. Set "chromeUserDataDir" and "chromeProfile" in config/flow.config.json, and make sure this Chrome profile is signed in with your Google account.`);
  }

  logger.info('Launching Chrome via direct+CDP method (anti-detection)', { chromePath, profileSource });

  try {
    // Try connecting to existing Chrome instance first
    return await attachToRunningChrome();
  } catch {
    // Launch Chrome directly (not via Playwright) for anti-detection
    return await launchChromeDirect({
      chromePath,
      cdpPort: CDP_PORT,
      headless,
      profileSource,
    });
  }
}

/**
 * Make sure the tab is on Flow. A tab already on Flow is left exactly where it
 * is: it may be inside a project where another agent has a job staged, and
 * Flow drops prompt drafts on navigation.
 */
export async function navigateToFlow(page, toolPage) {
  const currentUrl = page.url();
  if (isFlowUrl(currentUrl)) {
    logger.info('Tab already on Flow, not navigating', { url: currentUrl.substring(0, 100) });
    return { authenticated: true, url: currentUrl };
  }

  const targetUrl = toolPage === true
    ? 'https://labs.google/fx/tools/flow'
    : FLOW_URL;

  logger.info('Navigating to Google Flow', { url: targetUrl });
  await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(2000);

  const loadedUrl = page.url();
  logger.info('Flow page loaded', { url: loadedUrl.substring(0, 100) });

  if (loadedUrl.includes('accounts.google.com')) {
    return { authenticated: false, url: loadedUrl,
      message: 'OAuth blocked — Google detects automation. Use Chrome direct+CDP launch method.' };
  }

  return { authenticated: true, url: loadedUrl };
}
