import { logger } from '../utils/logger.js';
import { writePrivateFile } from '../utils/private-files.js';
import { isFlowUrl } from '../browser/connect.js';
import { get } from '../utils/config.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { detectPageElements } from '../browser/safe-actions.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { selectorFor, labelTexts, ariaTerms, iconNames, keyForUiName, PROMPT_EDITOR_SELECTOR } from '../browser/selectors.js';
import fs from 'fs';
import path from 'path';

const PROJECTS_FILE = path.resolve(get('flowHome', '.'), 'config', 'flow.projects.json');

// Session-level project ID extracted from the URL (/project/{id}).
// Persists across all tool calls in this MCP session so every generation
// goes into the same project without creating a new one each time.
let _sessionProjectId = null;
let _sessionProjectName = null;

export function extractProjectId(url) {
  const m = url.match(/\/project\/([^/?#]+)/);
  return m ? m[1] : null;
}

export function buildProjectUrl(baseUrl, projectId) {
  // baseUrl like https://labs.google/fx/tools/flow
  // project URL like https://labs.google/fx/tools/flow/project/{id}
  const base = baseUrl.replace(/\/+$/, '');
  return `${base}/project/${projectId}`;
}

/** Origin to build Flow URLs on: the tab's own when it is on flow.google.com. */
function flowOrigin(currentUrl) {
  try {
    const { hostname, origin } = new URL(currentUrl);
    if (hostname === 'flow.google.com') return origin;
  } catch { /* not a URL: fall through */ }
  return 'https://flow.google.com';
}

function projectUrlFor(currentUrl, projectId) {
  return `${flowOrigin(currentUrl)}/project/${projectId}`;
}

function mostRecentlyUsed(entries) {
  return entries.reduce((best, p) =>
    (!best || Date.parse(p.last_used || 0) > Date.parse(best.last_used || 0) ? p : best), null);
}

/** The stored project for a campaign (case-insensitive, most recently used), or null. */
export function findCampaignProject(projects, campaign) {
  if (!campaign) return null;
  const key = String(campaign).toLowerCase();
  return mostRecentlyUsed(projects.filter((p) => p.campaign && p.campaign.toLowerCase() === key));
}

function findNamedProject(projects, name) {
  if (!name) return null;
  const key = String(name).toLowerCase();
  return mostRecentlyUsed(projects.filter((p) => p.name && p.name.toLowerCase() === key));
}

/**
 * Record a project in the registry, updating the entry for the same Flow
 * project id if there is one, so a later MCP process can find it by campaign.
 * Mutates and returns the entry; the caller saves the store.
 */
export function rememberProject(store, { url, name, campaign, now = new Date() }) {
  const id = extractProjectId(url);
  const stamp = now.toISOString();
  let entry = id ? store.projects.find((p) => extractProjectId(p.url || '') === id) : null;
  if (!entry) {
    entry = {
      id: `proj_${now.getTime()}`,
      url,
      name: name || `Project ${now.toLocaleDateString('en-US')}`,
      created_at: stamp,
      last_used: stamp,
      tasks: [],
    };
    store.projects.push(entry);
  }
  if (name) entry.name = name;
  if (campaign) entry.campaign = campaign;
  entry.last_used = stamp;
  return entry;
}

/**
 * Decide which project a call works in. Pure: the caller performs it.
 *
 * - forceNew: create.
 * - campaign: its stored project (reused in place if the tab is already in it,
 *   opened otherwise), or a new project saved under that campaign. An unknown
 *   campaign never adopts whatever project the tab happens to be in.
 * - project_name without campaign: the stored project with that name, or new.
 * - no hints: the project the tab is in; else this session's project; else new.
 *
 * rename is true only for a project matched from our registry whose stored
 * name differs from the requested one, so another agent's project is never
 * renamed just because the tab was in it.
 *
 * @returns {{ action: 'reuse-current'|'open'|'create', projectId?, url?, entry?, rename: boolean }}
 */
export function decideProjectAction({
  currentUrl = '', campaign, name, forceNew = false, sessionProjectId = null, projects = [],
}) {
  const currentId = extractProjectId(currentUrl);
  if (forceNew) return { action: 'create', rename: false };

  if (campaign || name) {
    const entry = campaign ? findCampaignProject(projects, campaign) : findNamedProject(projects, name);
    if (!entry) return { action: 'create', rename: false };
    const projectId = extractProjectId(entry.url || '');
    const rename = !!name && String(name).toLowerCase() !== String(entry.name || '').toLowerCase();
    if (projectId && projectId === currentId) {
      return { action: 'reuse-current', projectId, entry, rename };
    }
    return { action: 'open', projectId, url: entry.url, entry, rename };
  }

  if (currentId) return { action: 'reuse-current', projectId: currentId, rename: false };
  if (sessionProjectId) {
    return { action: 'open', projectId: sessionProjectId, url: projectUrlFor(currentUrl, sessionProjectId), rename: false };
  }
  return { action: 'create', rename: false };
}

function loadProjects() {
  try {
    if (fs.existsSync(PROJECTS_FILE)) {
      return JSON.parse(fs.readFileSync(PROJECTS_FILE, 'utf-8'));
    }
  } catch (e) {
    logger.warn('Could not load projects file', { error: e.message });
  }
  return { projects: [] };
}

function saveProjects(data) {
  const dir = path.dirname(PROJECTS_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  writePrivateFile(PROJECTS_FILE, JSON.stringify(data, null, 2));
}

/**
 * List existing projects visible on the Flow homepage by scanning project cards.
 * Returns array of { name, url, fullText }.
 */
export async function listExistingProjects(page) {
  await goToFlowHome(page);

  logger.info('Scanning for existing projects...');

  // Try to find project cards — they have edit/delete action buttons
  const projects = await page.evaluate(() => {
    const result = [];
    // Look for elements that contain Edit/Delete buttons (project cards)
    const allCards = document.querySelectorAll(
      '[class*="card"], [class*="project"], li, article, [class*="grid"] > div'
    );
    allCards.forEach(card => {
      const text = (card.textContent || '').trim();
      const hasEditDelete = text.includes('Edit') || text.includes('Delete');
      if (hasEditDelete && text.length > 5 && text.length < 500) {
        // Extract project name (anything that's not edit/delete button text)
        const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
        const nameLines = lines.filter(l =>
          !l.includes('Edit') && !l.includes('Delete') &&
          !l.includes('edit') && !l.includes('delete') &&
          l.length > 1
        );
        result.push({
          name: nameLines.join(' | ') || 'Untitled project',
          fullText: text.substring(0, 300),
        });
      }
    });
    return result;
  });

  logger.info('Existing projects found', { count: projects.length });
  return projects;
}

// Where Flow puts focus when its project title is being edited:
// <flow-editable-text><input class="editable-text-input"></flow-editable-text>.
// The prompt editor (ProseMirror, role=textbox) and the header search input
// must never receive the name, and Enter in the prompt editor submits a
// generation, which in Video mode spends credits.
export function isProjectTitleInput(info) {
  if (!info || info.tag !== 'INPUT') return false;
  if (info.contentEditable || info.role === 'textbox') return false;
  if (info.type && info.type !== 'text') return false;
  return !!info.inEditableText || /(^|\s)editable-text-input(\s|$)/.test(info.className || '');
}

async function focusedElementInfo(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    return {
      tag: el.tagName,
      type: el.getAttribute('type'),
      className: typeof el.className === 'string' ? el.className : '',
      inEditableText: !!el.closest('flow-editable-text'),
      contentEditable: el.isContentEditable,
      role: el.getAttribute('role'),
    };
  });
}

/**
 * A name as it can be typed: keyboard.type presses Enter for "\n" and Tab for
 * "\t", so line breaks and other control characters become single spaces.
 */
export function cleanProjectName(name) {
  if (name === undefined || name === null) return '';
  return String(name).replace(/\s*[\u0000-\u001f\u007f]+\s*/g, ' ').trim();
}

/**
 * Type the name into the focused project title input and commit it with Enter.
 * Types nothing unless focus is verifiably on that input, and presses Enter
 * only if it is still there after typing.
 */
export async function typeIntoFocusedTitle(page, rawName) {
  const newName = cleanProjectName(rawName);
  if (!newName) return false;
  if (!isProjectTitleInput(await focusedElementInfo(page))) {
    logger.warn('Rename skipped: focus is not on the project title input');
    return false;
  }
  await page.keyboard.press('Control+a');
  await page.keyboard.type(newName, { delay: 30 });
  if (!isProjectTitleInput(await focusedElementInfo(page))) {
    logger.warn('Rename not committed: focus left the project title input while typing');
    return false;
  }
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  return true;
}

// Strategy A: the project's ⋮ menu → "Rename", which focuses the title input.
async function renameViaMenu(page, newName) {
  const moreMenuSelectors = [
    selectorFor('moreOptions', { tags: ['button'] }),
    '[class*="more-options"] button',
    'button:has([data-icon="more_vert"])',
  ];

  let menuOpened = false;
  for (const sel of moreMenuSelectors) {
    const btn = page.locator(sel).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      await page.waitForTimeout(500);
      menuOpened = true;
      logger.info('Opened project ⋮ menu', { selector: sel });
      break;
    }
  }
  if (!menuOpened) return false;

  const renameOption = page.locator(
    selectorFor('rename', { tags: ['[role="menuitem"]', 'button', 'li'] })
  ).first();
  if (!(await renameOption.isVisible().catch(() => false))) {
    // Close the menu if "Rename" wasn't found in it
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    return false;
  }

  await renameOption.click();
  await page.waitForTimeout(500);
  if (await typeIntoFocusedTitle(page, newName)) {
    logger.info('Project renamed via ⋮ menu', { newName });
    return true;
  }
  return false;
}

// Strategy B: click the project title itself to edit it in place.
async function renameViaTitle(page, newName) {
  const titleSelectors = [
    'flow-editable-text',
    'h1[contenteditable]',
    'h2[contenteditable]',
    '[data-testid*="project-title"]',
    '[data-testid*="projectTitle"]',
    '[aria-label*="project name"]',
    '[class*="project-name"]',
    '[class*="projectName"]',
    '[class*="project_name"]',
  ];

  for (const sel of titleSelectors) {
    const el = page.locator(sel).first();
    if (!(await el.isVisible().catch(() => false))) continue;
    await el.click();
    await page.waitForTimeout(500);
    if (await typeIntoFocusedTitle(page, newName)) {
      logger.info('Project renamed via title click', { newName, selector: sel });
      return true;
    }
  }
  return false;
}

/**
 * Rename the current project. Best effort: the name is typed only into a
 * verified project title input, and any failure is logged and reported as
 * false, never thrown, so a rename can never fail the tool that asked for it.
 */
export async function renameCurrentProject(page, rawName) {
  const newName = cleanProjectName(rawName);
  if (!newName) return false;
  logger.info('Renaming project...', { newName });

  try {
    if (await renameViaMenu(page, newName)) return true;
    if (await renameViaTitle(page, newName)) return true;
  } catch (err) {
    logger.warn('Project rename failed; continuing without it', { newName, error: err.message });
    return false;
  }

  await takeScreenshot(page, 'rename-project-skipped');
  logger.warn('Project rename skipped: the project title input could not be verified', { newName });
  return false;
}

async function goToFlowHome(page) {
  const currentUrl = page.url();
  if (isFlowUrl(currentUrl) && !currentUrl.includes('/project/')
      && new URL(currentUrl).hostname === 'flow.google.com') {
    return;
  }
  await page.goto(`${flowOrigin(currentUrl)}/`, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(2000);
}

/**
 * Create a new project: click "New project", optionally name it,
 * wait for the project page to load, store in local registry.
 * Returns { url, id, name }.
 */
export async function createNewProject(page, name, campaign) {
  // Ensure we're on the main Flow page (not inside a project)
  await goToFlowHome(page);

  logger.info('Creating new project...');

  // Click "New project"
  const newBtnSelectors = [selectorFor('newProject', { tags: ['button', 'a'] })];

  let clicked = false;
  for (const sel of newBtnSelectors) {
    try {
      const btn = page.locator(sel).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        clicked = true;
        break;
      }
    } catch { /* continue */ }
  }

  if (!clicked) {
    // Fallback: try to find any "add" or "new" button
    // "add" here is the Material Symbols ligature, not English prose — it is
    // the same in every language, which is why it works as a last resort.
    const fallback = page.locator(
      `[aria-label*="add"], button:has-text("add"), [class*="fab"], ${selectorFor('create', { tags: ['button'] })}`
    ).first();
    if (await fallback.isVisible().catch(() => false)) {
      await fallback.click();
    } else {
      await takeScreenshot(page, 'no-new-project-btn');
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
        'Could not find "New project" button on the Flow page');
    }
  }

  await page.waitForTimeout(4000);

  const projectUrl = page.url();
  logger.info('New project created', { url: projectUrl });

  let finalUrl = page.url();

  // If we're not inside a project (no /project/ in URL), click the project card
  if (!finalUrl.includes('/project/')) {
    logger.info('Not inside project page, clicking project card to enter...');
    await page.waitForTimeout(2000);

    // Find all project links, click the newest (first in DOM order)
    const cardClicked = await page.evaluate(() => {
      const links = document.querySelectorAll('a[href*="/project/"]');
      if (links.length > 0) {
        const link = links[0]; // newest project = first in order
        const href = link.getAttribute('href');
        if (href) {
          window.location.href = href.startsWith('http') ? href : window.location.origin + href;
          return true;
        }
      }
      return false;
    });

    if (cardClicked) {
      await page.waitForTimeout(3000);
      finalUrl = page.url();
      logger.info('Navigated into project', { url: finalUrl });
    } else {
      // Fallback: try clicking via Playwright
      const projectLink = page.locator('a[href*="/project/"]').first();
      if (await projectLink.isVisible().catch(() => false)) {
        await projectLink.click();
        await page.waitForTimeout(3000);
        finalUrl = page.url();
        logger.info('Navigated into project via click', { url: finalUrl });
      } else {
        await takeScreenshot(page, 'no-project-links');
        throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
          'Could not find project card to navigate into. ' +
          'The project was created but no card link was found.');
      }
    }
  }

  // Rename the project via the top-left title element (if a name was requested)
  if (name) {
    await renameCurrentProject(page, name);
  }

  // Store in local registry, with the campaign so later processes reopen it
  const store = loadProjects();
  const entry = rememberProject(store, { url: finalUrl, name, campaign });
  saveProjects(store);

  await takeScreenshot(page, 'new-project');

  return { url: finalUrl, id: entry.id, name: entry.name, campaign: entry.campaign };
}

/**
 * Ensure we are inside the right project. See decideProjectAction for the
 * rules; this performs its decision.
 *
 * context = { campaign, name, forceNew }; name is cleaned (cleanProjectName)
 * once here, before it is stored or typed.
 * Returns { url, reused, projectId, id?, name? }
 */
export async function ensureProjectInContext(page, rawContext = {}) {
  const context = { ...rawContext, name: cleanProjectName(rawContext.name) || undefined };
  const store = loadProjects();
  const decision = decideProjectAction({
    currentUrl: page.url(),
    campaign: context.campaign,
    name: context.name,
    forceNew: context.forceNew,
    sessionProjectId: _sessionProjectId,
    projects: store.projects,
  });
  logger.info('Project context decision', {
    action: decision.action, projectId: decision.projectId, campaign: context.campaign, name: context.name,
  });

  if (decision.action === 'open') {
    try {
      await page.goto(decision.url, { waitUntil: 'networkidle', timeout: 30000 });
      await page.waitForTimeout(2000);
    } catch (e) {
      logger.warn('Could not open the project', { url: decision.url, error: e.message });
    }
    if (extractProjectId(page.url()) !== decision.projectId) {
      logger.warn('Project no longer reachable, creating a new one', { url: decision.url });
      _sessionProjectId = null;
      _sessionProjectName = null;
      return createAndRemember(page, context);
    }
  }

  if (decision.action === 'create') return createAndRemember(page, context);

  _sessionProjectId = decision.projectId;
  const entry = decision.entry;
  if (entry) {
    entry.last_used = new Date().toISOString();
    if (_sessionProjectName === null) _sessionProjectName = entry.name;
  }

  if (decision.rename && context.name && context.name !== _sessionProjectName) {
    if (await renameCurrentProject(page, context.name)) {
      _sessionProjectName = context.name;
      if (entry) entry.name = context.name;
    }
  }
  if (entry) saveProjects(store);

  logger.info(decision.action === 'open' ? 'Reopened project' : 'Already in the project — reusing', {
    url: page.url(), projectId: decision.projectId,
  });
  return {
    url: page.url(),
    reused: true,
    projectId: decision.projectId,
    ...(entry ? { id: entry.id, name: entry.name } : {}),
  };
}

async function createAndRemember(page, context) {
  const result = await createNewProject(page, context.name, context.campaign);
  _sessionProjectId = extractProjectId(result.url);
  _sessionProjectName = result.name;
  logger.info('New project created, session ID set', { projectId: _sessionProjectId, campaign: context.campaign });
  return result;
}

/**
 * Wait until the project grid has rendered: Flow first paints a "Cargando..."
 * shell, and domcontentloaded fires long before the sidebar or the prompt
 * editor exist. Both anchors are language-free (the all-media filter's icon
 * ligature and the ProseMirror editor). Returns false once timeoutMs passes.
 */
export async function waitForProjectGrid(page, { timeoutMs = 20000, pollMs = 500 } = {}) {
  const anchors = [
    PROMPT_EDITOR_SELECTOR,
    ...iconNames('allMedia').map((icon) => `button:has(mat-icon:text-is("${icon}"))`),
  ];
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const selector of anchors) {
      if (await page.locator(selector).first().isVisible().catch(() => false)) return true;
    }
    if (Date.now() >= deadline) {
      logger.warn('The project grid did not finish loading', { timeoutMs, url: page.url() });
      return false;
    }
    await page.waitForTimeout(pollMs);
  }
}

/**
 * Navigate to a section in the current project's sidebar.
 * sections: "Characters", "Scenes", "Tools", "Trash"
 * Retries for up to timeoutMs while the sidebar renders.
 * Returns true if navigation succeeded, false otherwise.
 */
export async function navigateToSidebar(page, section, { timeoutMs = 15000, pollMs = 500 } = {}) {
  logger.info('Navigating to sidebar section', { section });

  // Callers pass English names ("Characters", "Scenes"). Google serves the
  // sidebar in the account's language, so resolve the name to its full
  // vocabulary and try every variant; an unknown name falls back to the
  // literal, which is the old behaviour.
  const key = keyForUiName(section);
  const names = key ? labelTexts(key) : [section];
  const scopes = ['[class*="sidebar"] ', 'nav ', '[class*="nav"] ', ''];

  const selectors = [];
  for (const scope of scopes) {
    for (const name of names) {
      selectors.push(`${scope}button:has-text("${name}")`);
      selectors.push(`${scope}a:has-text("${name}")`);
    }
  }
  if (key) {
    for (const term of ariaTerms(key)) {
      selectors.push(`[aria-label*="${term}" i]`);
    }
  }

  // The sidebar renders after the grid shell, so keep looking for a bounded
  // time instead of judging the page by its first paint.
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const selector of selectors) {
      try {
        const el = page.locator(selector).first();
        if (await el.isVisible().catch(() => false)) {
          await el.click();
          await page.waitForTimeout(1500);
          logger.info('Sidebar navigation done', { section, selector });
          return true;
        }
      } catch { /* try next */ }
    }
    if (Date.now() >= deadline) break;
    await page.waitForTimeout(pollMs);
  }

  // Fallback: detect all buttons and log them
  logger.warn('Sidebar section not found via selectors', { section });
  const elements = await detectPageElements(page);
  await takeScreenshot(page, `sidebar-${section}-not-found`);
  logger.info('Available buttons on page', {
    buttons: elements.buttons.map(b => b.text).filter(Boolean),
  });

  return false;
}

/**
 * Get the current page elements and detect the active sidebar section.
 * Returns the section that appears to be active, or null.
 */
export async function getActiveSidebarSection(page) {
  try {
    const section = await page.evaluate(() => {
      const active = document.querySelector(
        '[class*="sidebar"] [class*="active"], [class*="sidebar"] [aria-current="page"], nav [class*="active"]'
      );
      if (active) {
        return (active.textContent || '').trim();
      }
      return null;
    });
    return section;
  } catch {
    return null;
  }
}

/**
 * Store task metadata in the project registry after completing a task.
 */
export function registerTaskInProject(projectId, taskInfo) {
  if (!projectId) return;
  const store = loadProjects();
  const proj = store.projects.find(p => p.id === projectId);
  if (proj) {
    proj.tasks.push({
      ...taskInfo,
      timestamp: new Date().toISOString(),
    });
    proj.last_used = new Date().toISOString();
    saveProjects(store);
  }
}

/**
 * Get a human-readable description of the current project context
 * for use in tool responses.
 */
export async function getProjectContextInfo(page) {
  const url = page.url();
  const inProject = url.includes('/project/');
  let section = null;
  if (inProject) {
    section = await getActiveSidebarSection(page);
  }
  return {
    inProject,
    url,
    activeSection: section,
    projectId: inProject ? url.split('/project/')[1]?.split('/')[0] || url.split('/project/')[1] : null,
  };
}
