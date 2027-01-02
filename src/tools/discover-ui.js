import { logger } from '../utils/logger.js';
import { getPage } from '../browser/connect.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { assertFlowPageUrl } from '../utils/safe-urls.js';
import { writePrivateFile } from '../utils/private-files.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { detectPageElements } from '../browser/safe-actions.js';
import fs from 'fs';
import path from 'path';
import { getFlowHome } from '../utils/config.js';
import { ensureProjectInContext, navigateToSidebar, waitForProjectGrid } from '../navigation/project-navigator.js';
import { projectRootOf, isNotFoundUrl, chooseGridArchitect } from '../flow-tools/tool-rules.js';
import { openToolsPage, readAllTools, openToolCard, readAppletElements } from '../flow-tools/tools-ui.js';

/**
 * Discoveries are a runtime dump, so they go to a gitignored file. The
 * tracked config/selectors.map.json is never written: rewriting it on every
 * run left a large diff in the repository each time.
 */
export const DISCOVERED_SELECTORS_PATH = path.join(getFlowHome(), 'config', 'selectors.discovered.json');

const FLOW_ORIGIN = 'https://flow.google.com';

// Page name accepted from the caller → internal key. The order is the one the
// error message lists.
const PAGE_ALIASES = {
  main: 'main',
  'image-generation': 'image',
  'video-generation': 'video',
  characters: 'characters',
  scenes: 'scenes',
  images: 'images',
  'all-media': 'all-media',
  'tools-gallery': 'toolsGallery',
  'grid-architect': 'gridArchitect',
  // Older spellings.
  image: 'image',
  video: 'video',
  'tools gallery': 'toolsGallery',
  grid: 'gridArchitect',
};
const PAGE_NAMES = Object.keys(PAGE_ALIASES).slice(0, 9);

/**
 * Where each page is on today's Flow (2026-11-06). Characters, scenes, images
 * and all-media are filters of the project grid's sidebar, not routes; tools
 * live at /project/<id>/tools; Grid Architect is a tool opened from there.
 */
const TARGETS = {
  main: () => ({ needsProject: false }),
  image: () => ({ needsProject: true }),
  video: () => ({ needsProject: true }),
  characters: () => ({ needsProject: true, sidebar: 'Characters' }),
  scenes: () => ({ needsProject: true, sidebar: 'Scenes' }),
  images: () => ({ needsProject: true, sidebar: 'Images' }),
  'all-media': () => ({ needsProject: true, sidebar: 'All Media' }),
  toolsGallery: () => ({ needsProject: true, suffix: '/tools' }),
  gridArchitect: () => ({ needsProject: true, suffix: '/tools', tool: 'grid-architect' }),
};

export const DISCOVER_PAGES = Object.keys(TARGETS);

export function pageKeyOf(pageName) {
  const lower = String(pageName ?? 'main').toLowerCase().trim();
  return PAGE_ALIASES[lower] || lower;
}

/**
 * @param {string} pageKey - from pageKeyOf
 * @param {{origin: string, projectRoot: string|null}} where
 * @returns {{url: string, needsProject: boolean, sidebar?: string, tool?: string}}
 */
export function resolveDiscoverTarget(pageKey, { origin, projectRoot }) {
  const make = TARGETS[pageKey];
  if (!make) {
    throw new FlowError(ErrorCodes.INVALID_PARAMS,
      `Unknown page "${pageKey}". Pages: ${PAGE_NAMES.join(', ')}.`);
  }
  const { suffix, ...target } = make();
  if (!target.needsProject) return { ...target, url: `${origin}/` };
  return { ...target, url: `${projectRoot}${suffix || ''}` };
}

/** Merge one page's discovery into the runtime file. */
export function saveDiscovered(pageKey, entry, file = DISCOVERED_SELECTORS_PATH) {
  let map = { _description: 'Runtime dump of flow_discover_ui. Gitignored; never curated.', pages: {} };
  try {
    map = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (!map.pages || typeof map.pages !== 'object') map.pages = {};
  } catch { /* first run, or an unreadable file: start over */ }
  map.pages[pageKey] = entry;
  map._lastUpdated = new Date().toISOString();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writePrivateFile(file, JSON.stringify(map, null, 2));
  logger.info('Discovered selectors saved', { file, page: pageKey });
}

export async function handleDiscoverUi(args = {}) {
  const page = getPage();
  const pageName = args.page || 'main';
  const pageKey = pageKeyOf(pageName);
  if (!TARGETS[pageKey] && !args.url) {
    throw new FlowError(ErrorCodes.INVALID_PARAMS, `Unknown page "${pageName}". Pages: ${PAGE_NAMES.join(', ')}.`);
  }

  if (args.url) assertFlowPageUrl(args.url);

  let target = { url: args.url, needsProject: false };
  if (!args.url) {
    let projectRoot = null;
    if (TARGETS[pageKey]().needsProject) {
      await ensureProjectInContext(page, { name: args.project_name, campaign: args.campaign });
      projectRoot = projectRootOf(page.url()).root;
    }
    const origin = /^https:\/\/flow\.google\.com\//.test(page.url()) ? new URL(page.url()).origin : FLOW_ORIGIN;
    target = resolveDiscoverTarget(pageKey, { origin, projectRoot });
  }

  logger.info('Discovering UI', { page: pageName, pageKey, url: target.url?.substring(0, 100) });

  try {
    let applet = null;
    if (target.tool === 'grid-architect') {
      const { id } = await openToolsPage(page);
      const tool = await openToolCard(page, id, chooseGridArchitect(await readAllTools(page)));
      applet = await readAppletElements(tool.frame);
    } else {
      await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(3000);
      // The grid pages (image, video and the sidebar filters) first show a
      // "Cargando..." shell; read them only once the grid has rendered.
      if (target.needsProject && !/\/tools$/.test(target.url) && !isNotFoundUrl(page.url())
          && !(await waitForProjectGrid(page))) {
        throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, `The project grid at ${target.url} did not finish loading.`);
      }
      if (target.sidebar && !(await navigateToSidebar(page, target.sidebar))) {
        throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, `The project sidebar has no "${target.sidebar}" entry.`);
      }
      if (target.sidebar) await page.waitForTimeout(1500);
    }

    const currentUrl = page.url();
    if (isNotFoundUrl(currentUrl)) {
      throw new FlowError(ErrorCodes.FLOW_PAGE_NOT_FOUND, `Flow answered 404 for ${target.url}.`);
    }
    const title = await page.title();
    const screenshotPath = await takeScreenshot(page, `discover-${pageName}`);

    const visibleText = await page.evaluate(() => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null, false);
      const texts = [];
      while (walker.nextNode()) {
        const text = walker.currentNode.textContent?.trim();
        if (text && text.length > 2 && text.length < 200) {
          texts.push(text);
        }
      }
      return [...new Set(texts)].slice(0, 200);
    });

    const elements = await detectPageElements();
    const modelNames = visibleText.filter(t =>
      t.includes('Nano') || t.includes('Imagen') || t.includes('Veo') || t.includes('Omni') ||
      t.includes('Model')
    );
    const ratioTexts = visibleText.filter(t =>
      t.includes(':') && (t.includes('9') || t.includes('4') || t.includes('3') || t.includes('1'))
    );

    saveDiscovered(pageKey, {
      url: currentUrl,
      title,
      discoveredAt: new Date().toISOString(),
      selectors: {
        buttons: elements.buttons,
        inputs: elements.inputs,
        links: elements.links,
        headings: elements.headings,
        modelTexts: modelNames,
        ratioTexts,
        ...(applet ? { applet } : {}),
      },
    });

    return {
      status: 'discovered',
      page: pageName,
      pageKey,
      url: currentUrl,
      title,
      screenshot: screenshotPath,
      saved_to: DISCOVERED_SELECTORS_PATH,
      elements: {
        buttons: elements.buttons.map(b => b.text).filter(Boolean),
        inputs: elements.inputs.map(i => i.placeholder || i.ariaLabel || i.name).filter(Boolean),
        headings: elements.headings.map(h => `${h.level}: ${h.text}`),
        visible_models: modelNames,
        visible_ratios: ratioTexts,
        ...(applet ? { tool_inputs: applet.inputs, tool_buttons: applet.buttons } : {}),
      },
      totalButtonsFound: elements.buttons.length,
      totalInputsFound: elements.inputs.length,
    };
  } catch (err) {
    await takeScreenshot(page, `discover-error-${pageName}`);
    if (err instanceof FlowError) throw err;
    throw new FlowError(
      ErrorCodes.UNKNOWN_UI_CHANGE,
      `UI discovery failed for ${pageName}: ${err.message}`
    );
  }
}
