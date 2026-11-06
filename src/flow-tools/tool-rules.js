import { FlowError, ErrorCodes } from '../utils/errors.js';
import { extractProjectId } from '../navigation/project-navigator.js';
import { normalizeReferenceImages } from '../video/video-params.js';
import { parseCreditEstimate } from '../video/video-state.js';

/**
 * Pure rules for Flow's tools (applets): where they live, how one is found by
 * name, what a Grid Architect request means, and when running a tool is free.
 * The browser side lives in tools-ui.js.
 *
 * Live facts (es-419, 2026-11-06): tools are at /project/<id>/tools, a page
 * with three tabs (own tools, community, templates). Opening a card goes to
 * /project/<id>/tool/<toolId>. The old labs.google /tools URLs are 404s.
 */

const invalid = (message, details = {}) => new FlowError(ErrorCodes.INVALID_PARAMS, message, details);
const squash = (text) => String(text || '').replace(/\s+/g, ' ').trim();

/** Tabs of the tools page, in the order a name is looked up. */
export const TOOL_TABS = ['mine', 'templates', 'community'];

/**
 * The project the URL belongs to. Throws FLOW_PAGE_NOT_FOUND outside a project:
 * tools only exist inside one.
 * @returns {{id: string, root: string}}
 */
export function projectRootOf(url) {
  const parsed = new URL(url);
  const id = extractProjectId(parsed.pathname);
  if (!id) {
    throw new FlowError(ErrorCodes.FLOW_PAGE_NOT_FOUND, `The tab is not inside a Flow project: ${url}`);
  }
  return { id, root: `${parsed.origin}/project/${id}` };
}

export function toolsUrlOf(url) {
  return `${projectRootOf(url).root}/tools`;
}

/** Flow sends unknown routes to /404. */
export function isNotFoundUrl(url) {
  return /^\/404(?:\/|$)/.test(new URL(url).pathname);
}

/** The tool id when `url` is an opened tool of project `projectId`, else null. */
export function toolIdOf(url, projectId) {
  const escaped = projectId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new URL(url).pathname.match(new RegExp(`^/project/${escaped}/tool/([^/]+)/?$`));
  return match ? match[1] : null;
}

/**
 * Find a tool by exact name (whitespace squashed): own tools first, then
 * templates, then community.
 * @param {{mine: string[], templates: string[], community: string[]}} tabs
 * @returns {{tab: string, index: number, name: string}|null}
 */
export function findTool(tabs, name) {
  const wanted = squash(name);
  for (const tab of TOOL_TABS) {
    const index = (tabs[tab] || []).findIndex((n) => squash(n) === wanted);
    if (index !== -1) return { tab, index, name: squash(tabs[tab][index]) };
  }
  return null;
}

/** findTool, or an INVALID_PARAMS error naming close matches and the tools there are. */
export function requireTool(tabs, name) {
  const found = findTool(tabs, name);
  if (found) return found;

  const wanted = squash(name).toLowerCase();
  const all = TOOL_TABS.flatMap((tab) => tabs[tab] || []).map(squash);
  const close = [...new Set(all.filter((n) => wanted && (n.toLowerCase().includes(wanted) || wanted.includes(n.toLowerCase()))))];
  const parts = [`Flow has no tool named "${squash(name)}".`];
  if (close.length > 0) parts.push(`Did you mean: ${close.join(', ')}?`);
  parts.push(`Your tools: ${(tabs.mine || []).join(', ') || 'none'}.`);
  parts.push(`Templates: ${(tabs.templates || []).join(', ') || 'none'}.`);
  if ((tabs.community || []).length > 0) parts.push(`Community: ${tabs.community.length} tools.`);
  throw invalid(parts.join(' '), { requested: name, closeMatches: close });
}

const GRID_ARCHITECT_RE = /^(?:remix (?:of|de) )?grid architect$/i;

/**
 * Which card runs Grid Architect. Opening the template makes Flow create a
 * "Remix of Grid Architect" tool in the account, so an own copy is reused
 * first and the template is opened only when there is none.
 * @returns {{tab: string, index: number, name: string, createsTool: boolean}}
 */
export function chooseGridArchitect(tabs) {
  const mine = (tabs.mine || []).map(squash);
  const exact = mine.indexOf('Grid Architect');
  const own = exact !== -1 ? exact : mine.findIndex((n) => GRID_ARCHITECT_RE.test(n));
  if (own !== -1) return { tab: 'mine', index: own, name: mine[own], createsTool: false };

  const template = (tabs.templates || []).map(squash).indexOf('Grid Architect');
  if (template !== -1) return { tab: 'templates', index: template, name: 'Grid Architect', createsTool: true };
  throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
    'Flow lists no Grid Architect among your tools or the templates.', { tabs });
}

export const GRID_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4'];
const MAX_SHOTS = 9;
const IMAGE_ENGINE_RE = /nano\s*banana|imagen/i;

const optionalText = (value, field) => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !value.trim()) throw invalid(`${field} must be a non-empty string.`);
  return squash(value);
};

/**
 * Check a flow_use_grid_architect request before Flow is touched.
 *
 * With shot_prompts Grid Architect runs in Sequence mode, which has one box
 * per shot and no theme box, so the theme is put in front of every shot. The
 * grid is 2x2 for up to 4 shots and 3x3 for up to 9.
 *
 * @param {object} args - the tool arguments
 * @param {(p: string) => boolean} exists - injected so this stays pure
 */
export function planGridArchitect(args, exists) {
  const theme = typeof args.theme_prompt === 'string' ? squash(args.theme_prompt) : '';
  if (!theme) throw invalid('theme_prompt is required: the overall prompt for the grid.');

  let shots = [];
  if (args.shot_prompts !== undefined && args.shot_prompts !== null) {
    if (!Array.isArray(args.shot_prompts) || args.shot_prompts.some((s) => typeof s !== 'string' || !s.trim())) {
      throw invalid('shot_prompts must be an array of non-empty strings.');
    }
    if (args.shot_prompts.length > MAX_SHOTS) {
      throw invalid(`Grid Architect takes at most ${MAX_SHOTS} shot prompts (a 3x3 grid); got ${args.shot_prompts.length}.`);
    }
    shots = args.shot_prompts.map((s) => `${theme}. ${squash(s)}`);
  }

  const ratio = optionalText(args.ratio, 'ratio');
  if (ratio && !GRID_RATIOS.includes(ratio)) {
    throw invalid(`ratio must be one of ${GRID_RATIOS.join(', ')}; got "${ratio}".`);
  }
  const engine = optionalText(args.engine, 'engine');
  if (engine && !IMAGE_ENGINE_RE.test(engine)) {
    throw invalid(`engine must be an image model Grid Architect offers (Nano Banana 2, Nano Banana Pro); got "${engine}".`);
  }

  return {
    mode: shots.length > 0 ? 'sequence' : 'unified',
    theme,
    shots,
    shotBoxes: shots.length === 0 ? null : shots.length > 4 ? 9 : 4,
    engine,
    ratio,
    visualLogic: optionalText(args.visual_logic, 'visual_logic'),
    references: normalizeReferenceImages(args.references, exists),
    autoConfirm: args.auto_confirm === true,
  };
}

/**
 * Whether running a tool would be free: its engine must be an image model and
 * no credit cost above 0 may be shown anywhere. Flow's generic "this tool may
 * use credits" footer carries no number and does not count as a cost.
 * @param {{engine: string|null, texts: string[]}} shown
 * @returns {{free: boolean, credits: number|null, reason: string|null}}
 */
export function checkToolCost({ engine, texts }) {
  const credits = (texts || [])
    .map((t) => parseCreditEstimate(t))
    .filter((n) => n !== null)
    .reduce((max, n) => (max === null || n > max ? n : max), null);
  if (!engine || !IMAGE_ENGINE_RE.test(engine)) {
    return { free: false, credits, reason: `The tool's engine "${engine || 'unknown'}" is not an image model, so it may spend credits.` };
  }
  if (credits !== null && credits > 0) {
    return { free: false, credits, reason: `Flow says this run would use ${credits} credits.` };
  }
  return { free: true, credits, reason: null };
}
