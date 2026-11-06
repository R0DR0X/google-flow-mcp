import { logger } from '../utils/logger.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { dismissOverlays } from '../video/flow-video-ui.js';
import { projectRootOf, isNotFoundUrl, toolIdOf, TOOL_TABS } from './tool-rules.js';

/**
 * Browser side of Flow's tools (live es-419 DOM, 2026-11-06).
 *
 *   /project/<id>/tools                         the tools page
 *     button[role=radio] "Mis herramientas" / "Comunidad" / "Plantillas"
 *     flow-applet-card .applet-name             one card per tool; the card is
 *                                               not a link, clicking it opens
 *   /project/<id>/tool/<toolId>                 an opened tool
 *     flow-applet-view-header flow-editable-text input   the tool's title
 *     iframe[src*="/flow-applet-runner/"]       the tool's own UI, on a
 *                                               cross-origin host; reached
 *                                               through page.frames()
 *     flow-applet-chat-sidebar                  the tool-builder chat: never
 *                                               typed into
 *
 * Everything here navigates by URL or clicks inside the tools page and the
 * tool's frame. Nothing touches the project's main prompt or its Generate.
 */

const CARD = 'flow-applet-card';
const CARD_NAME = `${CARD} .applet-name`;
const TAB_RADIO = 'button[role="radio"]';
const TOOL_TITLE = 'flow-applet-view-header flow-editable-text input';
const RUNNER_SRC = /\/flow-applet-runner\//;

// Tab labels in the languages Flow has been seen in, with the live order as
// the fallback (mine, community, templates).
const TAB_LABELS = {
  mine: /^\s*(?:mis herramientas|my tools)\s*$/i,
  community: /^\s*(?:comunidad|community)\s*$/i,
  templates: /^\s*(?:plantillas|templates)\s*$/i,
};
const TAB_ORDER = ['mine', 'community', 'templates'];

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();

async function fail(page, code, message, shot) {
  const screenshot = await takeScreenshot(page, shot);
  throw new FlowError(code, message, { url: page.url(), screenshot });
}

/**
 * Open the current project's tools page. Fails, instead of reporting it open,
 * on a 404 or when the page does not show the tool tabs.
 * @returns {Promise<{id: string, root: string, url: string}>}
 */
export async function openToolsPage(page) {
  const { id, root } = projectRootOf(page.url());
  await dismissOverlays(page);
  logger.info('Opening the project tools page', { url: `${root}/tools` });
  await page.goto(`${root}/tools`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.locator(TAB_RADIO).first().waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});

  if (isNotFoundUrl(page.url())) {
    await fail(page, ErrorCodes.FLOW_PAGE_NOT_FOUND, `Flow answered 404 for the tools page (${root}/tools).`, 'tools-404');
  }
  const onTools = new URL(page.url()).pathname === `/project/${id}/tools`;
  if (!onTools || (await page.locator(TAB_RADIO).count()) < 3) {
    await fail(page, ErrorCodes.UNKNOWN_UI_CHANGE, `Flow's tools page did not open (at ${page.url()}).`, 'tools-not-open');
  }
  return { id, root, url: page.url() };
}

async function tabRadio(page, tab) {
  const byLabel = page.locator(TAB_RADIO).filter({ hasText: TAB_LABELS[tab] }).first();
  if (await byLabel.isVisible().catch(() => false)) return byLabel;
  return page.locator(TAB_RADIO).nth(TAB_ORDER.indexOf(tab));
}

/** Tool names of the current tab, once the card list stops changing. */
async function readCardNames(page) {
  let previous = null;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const names = (await page.locator(CARD_NAME).allTextContents().catch(() => [])).map(squash);
    if (previous && names.length > 0 && names.join('\n') === previous.join('\n')) return names;
    previous = names;
    await page.waitForTimeout(700);
  }
  return previous || [];
}

/** Switch the tools page to `tab` (mine, community, templates) and read its tool names. */
export async function readToolsTab(page, tab) {
  const radio = await tabRadio(page, tab);
  if ((await radio.getAttribute('aria-checked').catch(() => null)) !== 'true') {
    await radio.click();
    await page.waitForTimeout(1500);
  }
  if ((await radio.getAttribute('aria-checked').catch(() => null)) !== 'true') {
    await fail(page, ErrorCodes.UNKNOWN_UI_CHANGE, `Could not switch the tools page to its "${tab}" tab.`, `tools-tab-${tab}`);
  }
  return readCardNames(page);
}

/** Every tool name on the tools page, per tab. The page must be open. */
export async function readAllTools(page) {
  const tabs = {};
  for (const tab of TOOL_TABS) tabs[tab] = await readToolsTab(page, tab);
  return tabs;
}

/** The frame running the opened tool's UI, or null within timeoutMs. */
export async function appletFrame(page, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      const element = await frame.frameElement().catch(() => null);
      const src = element ? await element.getAttribute('src').catch(() => '') : '';
      if (RUNNER_SRC.test(src || '')) {
        const ready = await frame.locator('button, input, textarea').count().catch(() => 0);
        if (ready > 0) return frame;
      }
    }
    if (Date.now() >= deadline) return null;
    await page.waitForTimeout(500);
  }
}

/**
 * Open the tool `choice` ({tab, name}) from the tools page and wait for its
 * UI. Fails when the URL does not become /project/<id>/tool/<toolId> or the
 * tool's frame never loads.
 * @returns {Promise<{toolId: string, url: string, title: string, frame: import('playwright').Frame}>}
 */
export async function openToolCard(page, projectId, choice) {
  const names = await readToolsTab(page, choice.tab);
  const index = names.indexOf(choice.name);
  if (index === -1) {
    await fail(page, ErrorCodes.UNKNOWN_UI_CHANGE, `The tool "${choice.name}" vanished from the tools page.`, 'tool-card-missing');
  }
  logger.info('Opening Flow tool', { name: choice.name, tab: choice.tab });
  const card = page.locator(CARD).nth(index);
  const target = card.locator('.applet-card-main').first();
  await ((await target.count()) > 0 ? target : card).click();

  const deadline = Date.now() + 20000;
  let toolId = null;
  while (Date.now() < deadline && !toolId) {
    await page.waitForTimeout(500);
    if (isNotFoundUrl(page.url())) break;
    toolId = toolIdOf(page.url(), projectId);
  }
  if (!toolId) {
    await fail(page, isNotFoundUrl(page.url()) ? ErrorCodes.FLOW_PAGE_NOT_FOUND : ErrorCodes.UNKNOWN_UI_CHANGE,
      `The tool "${choice.name}" did not open (at ${page.url()}).`, 'tool-not-opened');
  }

  const frame = await appletFrame(page);
  if (!frame) {
    await fail(page, ErrorCodes.UNKNOWN_UI_CHANGE, `The tool "${choice.name}" opened but its UI never loaded.`, 'tool-ui-missing');
  }
  const title = squash(await page.locator(TOOL_TITLE).first().inputValue({ timeout: 3000 }).catch(() => '')) || choice.name;
  return { toolId, url: page.url(), title, frame };
}

/**
 * Throw unless the tab is still on tool `toolId`. Called right before typing
 * into a tool or pressing its Generate, so nothing lands anywhere else.
 */
export async function assertOnTool(page, projectId, toolId) {
  if (toolIdOf(page.url(), projectId) !== toolId) {
    await fail(page, ErrorCodes.UNKNOWN_UI_CHANGE,
      `The tab left the tool before it was filled (now at ${page.url()}); nothing was typed or submitted.`, 'tool-left');
  }
}

/** Inputs and buttons of the tool's own UI, for reporting. */
export async function readAppletElements(frame) {
  return frame.evaluate(() => {
    const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const labelOf = (el) => (el.id && document.querySelector(`label[for="${el.id}"]`)?.textContent) || el.closest('label')?.textContent || '';
    return {
      inputs: [...document.querySelectorAll('input:not([type=hidden]), textarea, select')].filter(visible).map((el) => ({
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute('type') || null,
        placeholder: el.getAttribute('placeholder') || null,
        label: (el.getAttribute('aria-label') || labelOf(el) || '').replace(/\s+/g, ' ').trim() || null,
        name: el.getAttribute('name') || null,
      })),
      buttons: [...document.querySelectorAll('button')].filter(visible)
        .map((b) => b.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean),
    };
  }).catch(() => ({ inputs: [], buttons: [] }));
}

/**
 * Fill the tool's own inputs: each key matches an input's placeholder,
 * aria-label, label or name (case-insensitive). Only the tool's frame is
 * searched, so the project prompt and the tool-builder chat are never typed
 * into. Nothing is submitted.
 * @returns {Promise<{filled: string[], not_found: string[]}>}
 */
export async function fillAppletParams(frame, params) {
  const filled = [];
  const notFound = [];
  for (const [key, value] of Object.entries(params || {})) {
    if (typeof value !== 'string' && typeof value !== 'number') {
      notFound.push(key);
      continue;
    }
    const index = await frame.evaluate((wanted) => {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const labelOf = (el) => (el.id && document.querySelector(`label[for="${el.id}"]`)?.textContent) || el.closest('label')?.textContent || '';
      const fields = [...document.querySelectorAll('input:not([type=hidden]), textarea, select')];
      return fields.findIndex((el) => [el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('name'), labelOf(el)]
        .some((t) => t && norm(t) === norm(wanted)));
    }, key).catch(() => -1);
    if (index === -1) {
      notFound.push(key);
      continue;
    }
    const field = frame.locator('input:not([type=hidden]), textarea, select').nth(index);
    if ((await field.evaluate((el) => el.tagName)) === 'SELECT') await field.selectOption(String(value));
    else await field.fill(String(value));
    filled.push(key);
  }
  return { filled, not_found: notFound };
}
