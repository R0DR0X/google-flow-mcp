import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getFlowHome } from '../utils/config.js';
import { logger } from '../utils/logger.js';

/**
 * Language-independent selectors for the Google Flow UI.
 *
 * Google serves Flow in the account's language, so every selector written as
 * `button:has-text("Download")` is a bug that only shows up on someone else's
 * account. Each control's vocabulary lives in config/ui-labels.json and is read
 * through here, in this order of preference:
 *
 *   1. Material Symbols icon ligatures — the same bytes in every language.
 *   2. aria-label substrings.
 *   3. Visible text, per language — the fallback, not the anchor.
 *
 * config/selectors.map.json is deliberately NOT the source: it is an old
 * discovery dump. flow_discover_ui now writes to the gitignored
 * config/selectors.discovered.json instead.
 */

// Two candidates on purpose. getFlowHome() is the configured install root, but
// it resolves differently for the bundled dist/ build than for src/, and a miss
// here would quietly drop the whole vocabulary — which looks exactly like the
// English-only bug this file exists to kill. The module-relative path is the
// backstop.
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const LABELS_CANDIDATES = [
  path.join(getFlowHome(), 'config', 'ui-labels.json'),
  path.resolve(MODULE_DIR, '..', '..', 'config', 'ui-labels.json'),
  path.resolve(MODULE_DIR, '..', 'config', 'ui-labels.json'),
];

function loadLabels() {
  for (const candidate of LABELS_CANDIDATES) {
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf-8'));
      return parsed.labels || {};
    } catch { /* try the next candidate */ }
  }

  logger.error(
    `[SELECTORS] Could not load ui-labels.json from any of: ${LABELS_CANDIDATES.join(', ')}. ` +
      'Every label lookup will now throw rather than silently degrading to English-only matching.'
  );
  return {};
}

const LABELS = loadLabels();

export const LABEL_KEYS = Object.keys(LABELS);

function entry(key) {
  const found = LABELS[key];
  if (!found) {
    // Loud on purpose. A typo used to degrade into a selector that matched
    // nothing, which surfaces much later as "the UI must have changed".
    throw new Error(
      `Unknown label "${key}". Known labels: ${LABEL_KEYS.join(', ') || '(none — ui-labels.json failed to load)'}`
    );
  }
  return found;
}

/** Every visible-text variant for a control, across all configured languages. */
export function labelTexts(key) {
  const byLanguage = entry(key).text || {};
  const all = Object.values(byLanguage).flat();
  // Longest first: with substring matching, "New character" must win over
  // "New" so the more specific control is tried before the generic one.
  return [...new Set(all)].sort((a, b) => b.length - a.length);
}

/** Material Symbols ligature names — identical in every language. */
export function iconNames(key) {
  return [...(entry(key).icons || [])];
}

/** aria-label substrings to match case-insensitively. */
export function ariaTerms(key) {
  return [...(entry(key).aria || [])];
}

/**
 * The prompt / description editor.
 *
 * Flow builds it with ProseMirror inside its prompt box component, the same
 * on the project grid, the character form and the scene editor (live es-419
 * DOM, 2026-11-06). The anchor is structural and therefore language-free.
 * contenteditable="true" leaves out the scene editor's box, which stays
 * read-only until a clip is selected. Scope it with a parent component
 * (e.g. `flow-character-prompt-box`) when a page could hold more than one.
 */
export const PROMPT_EDITOR_SELECTOR =
  'flow-base-prompt-box div[role="textbox"][contenteditable="true"]';

/**
 * Aspect ratio → the Radix tab trigger id Flow renders for it.
 *
 * Read off the live DOM: the tabs are
 * `<button role="tab" id="radix-:r1c:-trigger-LANDSCAPE">crop_16_916:9</button>`.
 * Note the textContent — the icon ligature is glued to the label, so the old
 * `hasText: /^16:9$/` filter could never match and the ratio was silently
 * never applied. The trigger suffix carries no language at all.
 */
export const RATIO_TRIGGERS = {
  '16:9': 'LANDSCAPE',
  '4:3': 'LANDSCAPE_4_3',
  '1:1': 'SQUARE',
  '3:4': 'PORTRAIT_3_4',
  '9:16': 'PORTRAIT',
};

/** Selector for the aspect-ratio tab, anchored on the language-free trigger id. */
export function ratioTabSelector(ratio) {
  const trigger = RATIO_TRIGGERS[ratio];
  if (!trigger) return null;
  return `[role="tab"][id$="-trigger-${trigger}"]`;
}

/**
 * Resolve a caller-supplied English UI name to its label key.
 *
 * Callers across the codebase pass literals like "Characters" or "All Media".
 * Those are English, so they only ever matched an English account — this maps
 * them onto the multi-language vocabulary. An unmapped name is returned as
 * null so the caller can fall back to matching the literal.
 *
 * @param {string} name
 * @returns {string|null}
 */
export function keyForUiName(name) {
  const normalised = String(name || '').toLowerCase().replace(/[\s_-]+/g, '');
  const direct = LABEL_KEYS.find((k) => k.toLowerCase() === normalised);
  if (direct) return direct;
  return null;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A case-insensitive regex matching any language variant of a control.
 * For Playwright's `filter({ hasText })` and for raw innerText checks.
 *
 * @param {string} key
 * @param {{exact?: boolean}} [options] - exact anchors the match to the whole
 *   string, for cases where a substring would be too greedy.
 */
export function labelRegex(key, { exact = false } = {}) {
  const variants = [...labelTexts(key), ...iconNames(key)].map(escapeRegex);
  if (variants.length === 0) {
    throw new Error(`Label "${key}" has no text or icon variants to match on.`);
  }
  const body = `(?:${variants.join('|')})`;
  return new RegExp(exact ? `^${body}$` : body, 'i');
}

/** True when `text` contains any language variant of the control. */
export function matchesLabel(text, key) {
  if (!text) return false;
  return labelRegex(key).test(text);
}

/**
 * Build a CSS selector list covering a control in every language.
 *
 * @param {string} key
 * @param {object} [options]
 * @param {string[]} [options.tags] - element tags to match text against.
 * @param {boolean} [options.includeAria] - add [aria-label*="..." i] branches.
 * @param {boolean} [options.includeIcons] - add icon-ligature branches.
 * @returns {string} comma-separated selector, icons first.
 */
export function selectorFor(key, options = {}) {
  const {
    tags = ['button'],
    includeAria = true,
    includeIcons = true,
  } = options;

  const parts = [];

  // Icons first: they are the anchor that survives a language change.
  if (includeIcons) {
    for (const icon of iconNames(key)) {
      for (const tag of tags) parts.push(`${tag}:has-text("${icon}")`);
    }
  }

  if (includeAria) {
    for (const term of ariaTerms(key)) {
      parts.push(`[aria-label*="${term}" i]`);
    }
  }

  for (const text of labelTexts(key)) {
    for (const tag of tags) parts.push(`${tag}:has-text("${text}")`);
  }

  return [...new Set(parts)].join(', ');
}

/**
 * Selector for a name that may or may not be part of the known vocabulary.
 *
 * Used where the name comes from the caller (a tool name, a sidebar section):
 * if it maps to a known label it gets the full multi-language treatment,
 * otherwise it is matched literally — which is what a user-supplied name
 * needs anyway.
 *
 * @param {string} name
 * @param {{tags?: string[]}} [options]
 */
export function selectorForUiName(name, { tags = ['button', 'a'] } = {}) {
  const key = keyForUiName(name);
  if (key) return selectorFor(key, { tags });

  const safe = String(name).replace(/"/g, '');
  return tags.map((tag) => `${tag}:has-text("${safe}")`).join(', ');
}

/**
 * Selector for a field identified by its placeholder or aria-label, in any
 * language. Left tagless on purpose: Flow renders some of these as
 * contenteditable divs with a data-placeholder rather than as real inputs.
 */
export function inputSelectorFor(key) {
  const terms = [...ariaTerms(key), ...labelTexts(key)];
  const parts = [];
  for (const term of terms) {
    parts.push(`[placeholder*="${term}" i]`);
    parts.push(`[data-placeholder*="${term}" i]`);
    parts.push(`[aria-label*="${term}" i]`);
  }
  return [...new Set(parts)].join(', ');
}
