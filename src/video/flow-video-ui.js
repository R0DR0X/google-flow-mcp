import path from 'path';
import { logger } from '../utils/logger.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { labelTexts } from '../browser/selectors.js';
import {
  RATIO_ICONS,
  parseSettingsChip,
  modelCandidates,
  stripLeadingIcon,
  modelNameFromButton,
  parseCreditEstimate,
  mediaKey,
} from './video-state.js';

/**
 * Browser-side helpers for Flow's video prompt box (flow.google.com, read off
 * the live es-419 DOM on 2026-11-06).
 *
 * Anchors are structural (Angular component tags, ARIA roles) or Material
 * Symbols ligatures, which are the same bytes in every language:
 *
 *   flow-base-prompt-box                       the prompt box
 *     div[role=textbox][contenteditable]       ProseMirror editor (NOT Slate)
 *     button[aria-haspopup=true] "add"         opens the ingredient picker
 *     button "Video · 720p · 8 s crop_16_9 x1" settings chip (summary)
 *     button "arrow_forward"                   Generate — never clicked here
 *     flow-ingredient-chip                     one per attached reference
 *   flow-prompt-box-settings                   panel opened by the chip
 *     button[role=radio] "videocam…" / "chrome_extension…" / "crop_16_9…" /
 *       "8 s" / "x1"                           mat-button-toggles
 *     button[aria-haspopup=menu] "… arrow_drop_down" → [role=menuitem]
 *   flow-add-menu-popover-content              ingredient picker
 *     button "upload…"                         opens a native file chooser
 *     [role=option] .asset-title               one row per asset
 *   flow-video-tile                            a video in the project grid;
 *     img.thumbnail, swapped for <video src> on hover
 *
 * safe-actions.configureGenerationUI targets the previous UI (role=tab ids
 * "trigger-VIDEO", a Slate editor), none of which exists any more, so the
 * video path drives the settings panel itself.
 */

export const PROMPT_BOX = 'flow-base-prompt-box';
const EDITOR = 'div[role="textbox"][contenteditable="true"]';
const SETTINGS_PANEL = 'flow-prompt-box-settings';
const PICKER = 'flow-add-menu-popover-content';
const DIALOGS = '[role="dialog"], [role="alertdialog"], mat-dialog-container';

const ADD_TO_PROMPT_RE = new RegExp(
  [...labelTexts('addToPrompt'), 'Agregar a la instrucción', 'Add to instructions']
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|'),
  'i',
);

// Exact button texts that confirm a dialog: the shared "accept" vocabulary
// plus consent wording. SPEND_TEXTS confirm a paid generation and are only
// clicked once the caller has authorised spending (auto_confirm=true).
const CONFIRM_TEXTS = [
  ...labelTexts('accept'),
  'Acepto', 'Entendido', 'I agree', 'Agree', 'Got it',
].map((t) => t.toLowerCase());
const SPEND_TEXTS = ['Continuar', 'Generar', 'Sí', 'Continue', 'Generate', 'Yes'].map((t) => t.toLowerCase());

// A dialog that talks about credits or generating is a spend confirmation.
const SPEND_DIALOG_RE = /cr[ée]dit|generat|generaci|gerar/i;

const isConfirmText = (text, allowSpend = true) => {
  const t = String(text || '').trim().toLowerCase();
  return CONFIRM_TEXTS.includes(t) || (allowSpend && SPEND_TEXTS.includes(t));
};

export function promptEditor(page) {
  return page.locator(`${PROMPT_BOX} ${EDITOR}, ${EDITOR}`).first();
}

export function generateButton(page) {
  return page.locator(`${PROMPT_BOX} button`).filter({ hasText: /^arrow_forward$/ }).first();
}

function settingsChip(page) {
  return page.locator(`${PROMPT_BOX} button`)
    .filter({ hasText: /crop_[a-z0-9_]+/ })
    .filter({ hasText: /\bx[1-4]\b/ })
    .first();
}

export async function readSettingsChip(page) {
  const text = await settingsChip(page).textContent().catch(() => '');
  return { text: String(text || '').replace(/\s+/g, ' ').trim(), ...parseSettingsChip(text) };
}

export async function countIngredientChips(page) {
  return page.locator(`${PROMPT_BOX} flow-ingredient-chip`).count();
}

/**
 * Leave the project on its grid. Generating from a scene editor
 * (/project/<id>/edit/<scene>) would add a clip there, and the new video would
 * never appear as a grid tile.
 */
export async function openProjectGrid(page) {
  const url = new URL(page.url());
  const match = url.pathname.match(/^(.*\/project\/[^/]+)\/.+/);
  if (match) {
    logger.info('Leaving project sub-view for the grid', { from: url.pathname });
    await page.goto(`${url.origin}${match[1]}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.locator(EDITOR).first().waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1500);
  }
  // Show every media type, so a new video tile is not hidden by an
  // "Images"-only filter. "dashboard" is the icon ligature of that section.
  const allMedia = page.locator('button').filter({ hasText: /^dashboard\s*\S/ }).first();
  if (await allMedia.isVisible().catch(() => false)) {
    await allMedia.click();
    await page.waitForTimeout(1000);
  }
}

/** Close the settings panel; it covers the editor while open. */
export async function closeSettingsPanel(page) {
  const panel = page.locator(SETTINGS_PANEL).first();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!(await panel.isVisible().catch(() => false))) return;
    await page.mouse.move(1, 1);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
  }
  if (await panel.isVisible().catch(() => false)) {
    await settingsChip(page).click({ force: true }).catch(() => {});
    await page.waitForTimeout(600);
  }
}

/** Remove any prompt text and ingredient chips left from an earlier call. */
export async function clearPrompt(page) {
  await closeSettingsPanel(page);
  const clearBtn = page.locator(`${PROMPT_BOX} button`).filter({ hasText: /^close$/ }).first();
  if (await clearBtn.isVisible().catch(() => false)) {
    await clearBtn.click();
    await page.waitForTimeout(500);
  }
  const editor = promptEditor(page);
  await editor.click();
  await editor.fill('');
}

/**
 * Put the prompt in the editor. insertText, not type(): a typed newline is an
 * Enter keypress, and Enter submits — the caller passes text that has already
 * had its line breaks removed, and insertText adds no keystrokes of its own.
 */
export async function fillPrompt(page, text) {
  const editor = promptEditor(page);
  await editor.click();
  await page.keyboard.insertText(text);
  await page.waitForTimeout(400);
  const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const shown = squash(await editor.textContent().catch(() => ''));
  if (!shown.includes(squash(text).slice(0, 40))) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
      'The prompt did not land in Flow\'s editor.', { expected: text.slice(0, 80), shown: shown.slice(0, 80) });
  }
}

/**
 * Hover tooltips ("Solución: 720p") linger over the panel after a click and
 * intercept the next one. Parking the mouse in the corner dismisses them.
 */
async function dismissTooltips(page) {
  await page.mouse.move(1, 1);
  await page.waitForTimeout(300);
}

async function selectRadio(panel, pattern) {
  const radio = panel.locator('button[role="radio"]').filter({ hasText: pattern }).first();
  if (!(await radio.isVisible().catch(() => false))) return false;
  if ((await radio.getAttribute('aria-checked')) !== 'true') {
    await dismissTooltips(panel.page());
    await radio.click();
    await panel.page().waitForTimeout(700);
  }
  return (await radio.getAttribute('aria-checked')) === 'true';
}

async function radioTexts(panel, pattern) {
  const texts = await panel.locator('button[role="radio"]').allTextContents();
  return texts.map((t) => t.replace(/\s+/g, ' ').trim()).filter((t) => pattern.test(t));
}

const secondsOf = (text) => {
  const match = String(text || '').match(/(\d+)\s*s\b/);
  return match ? Number(match[1]) : null;
};

/**
 * Omni 1.2 Flash sets length with a slider ("Longitud", 3-15 s) whose
 * aria-valuetext is a step index, not seconds. So step with the arrow keys
 * and read the seconds label until it shows the target.
 * @returns {Promise<{ok: boolean, range: string}>}
 */
async function setDurationSlider(panel, seconds) {
  const input = panel.locator('input[type="range"]').first();
  const label = panel.locator('.duration-slider-value').first();
  const read = async () => secondsOf(await label.textContent().catch(() => ''));

  const settle = () => panel.page().waitForTimeout(300);
  await input.press('Home');
  await settle();
  const min = await read();
  await input.press('End');
  await settle();
  const max = await read();
  const range = `${min}-${max} s`;
  if (min === null || max === null || seconds < min || seconds > max) return { ok: false, range };

  for (let step = 0; step < 40; step += 1) {
    const current = await read();
    if (current === seconds) return { ok: true, range };
    await input.press(current > seconds ? 'ArrowLeft' : 'ArrowRight');
    await settle();
  }
  return { ok: (await read()) === seconds, range };
}

async function openModelMenu(page, menuBtn) {
  await dismissTooltips(page);
  await menuBtn.click();
  const items = page.locator('[role="menuitem"]');
  await items.first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  return items;
}

/**
 * Select the model, trying each candidate version in menu order until one can
 * produce the requested duration. A version shows duration toggles (Omni 1.1
 * Flash: 4/6/8/10 s), a length slider (Omni 1.2 Flash: 3-15 s), or neither,
 * in which case its one fixed duration is what the settings chip reports
 * (Veo 3.1: 8 s).
 */
async function selectModelForDuration(page, panel, menuBtn, model, duration) {
  let items = await openModelMenu(page, menuBtn);
  const optionTexts = (await items.allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim());
  const candidates = modelCandidates(model, optionTexts);
  if (candidates.length === 0) {
    await page.keyboard.press('Escape');
    throw new FlowError(ErrorCodes.MODEL_NOT_AVAILABLE,
      `Flow does not offer video model "${model}". Offered: ${optionTexts.map(stripLeadingIcon).join(', ')}`,
      { requested: model, offered: optionTexts.map(stripLeadingIcon) });
  }

  const seconds = Number.parseInt(duration, 10);
  const tried = [];
  for (let i = 0; i < candidates.length; i += 1) {
    if (i > 0) items = await openModelMenu(page, menuBtn);
    await items.filter({ hasText: candidates[i] }).first().click();
    await page.waitForTimeout(900);
    const name = stripLeadingIcon(candidates[i]);

    const offered = await radioTexts(panel, /^\d+\s*s$/);
    const hasSlider = await panel.locator('input[type="range"]').first().isVisible().catch(() => false);
    if (offered.length > 0) {
      tried.push(`${name}: ${offered.join(', ')}`);
      if (await selectRadio(panel, new RegExp(`^${seconds}\\s*s$`))) return name;
    } else if (hasSlider) {
      const { ok, range } = await setDurationSlider(panel, seconds);
      tried.push(`${name}: ${range}`);
      if (ok) return name;
    } else {
      const fixed = (await readSettingsChip(page)).duration;
      tried.push(`${name}: ${fixed || 'unknown'} only`);
      if (fixed === duration) return name;
    }
  }
  throw new FlowError(ErrorCodes.INVALID_PARAMS,
    `No version of ${model} in Flow offers ${duration}. Offered: ${tried.join('; ')}`,
    { requested: duration, offered: tried });
}

/**
 * Drive the settings panel: Video mode, model + duration, Ingredients
 * sub-mode, ratio, quantity. Order matters — switching model changes which
 * durations exist (Veo 3.1 shows none, it is fixed at 8 s).
 *
 * @returns {{ modelShown: string, creditEstimate: number|null }}
 */
export async function configureVideoSettings(page, { model, ratio, duration, quantity, useIngredients }) {
  await settingsChip(page).click();
  const panel = page.locator(SETTINGS_PANEL).first();
  await panel.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  if (!(await panel.isVisible().catch(() => false))) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'Flow\'s generation settings panel did not open.');
  }

  try {
    if (!(await selectRadio(panel, /^videocam/))) {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'Could not switch Flow to Video mode.');
    }

    // Model: always picked from the menu, so "Omni Flash" resolves the same
    // way whatever version happens to be selected now.
    const menuBtn = panel.locator('button[aria-haspopup="menu"]').filter({ hasText: 'arrow_drop_down' }).first();
    await selectModelForDuration(page, panel, menuBtn, model, duration);

    if (useIngredients && !(await selectRadio(panel, /^chrome_extension/))) {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
        'Could not switch Flow to Ingredients, which reference images need.');
    }

    const ratioIcon = RATIO_ICONS[ratio];
    if (!ratioIcon || !(await selectRadio(panel, new RegExp(`^${ratioIcon}(?!_)`)))) {
      throw new FlowError(ErrorCodes.RATIO_NOT_AVAILABLE, `Flow does not offer ratio ${ratio} for this video model.`);
    }

    if (!(await selectRadio(panel, new RegExp(`^x${quantity}$`)))) {
      logger.warn('Could not set video quantity', { quantity });
    }

    const modelShown = modelNameFromButton(await menuBtn.textContent().catch(() => ''));
    const creditEstimate = parseCreditEstimate(await panel.innerText().catch(() => ''));
    logger.info('Video settings staged', { modelShown, creditEstimate });
    return { modelShown, creditEstimate };
  } finally {
    await closeSettingsPanel(page);
  }
}

/**
 * Accept any blocking dialog (upload rights/consent, and — only with
 * allowSpend — a credit confirmation): tick its checkboxes, then click its
 * confirming button.
 * @returns {Promise<string[]>} the text of each dialog accepted
 */
export async function acceptBlockingDialogs(page, { allowSpend = false } = {}) {
  const accepted = [];
  const dialogs = page.locator(DIALOGS);
  const count = await dialogs.count();
  for (let i = 0; i < count; i += 1) {
    const dialog = dialogs.nth(i);
    if (!(await dialog.isVisible().catch(() => false))) continue;
    const text = ((await dialog.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').slice(0, 200);
    if (!allowSpend && SPEND_DIALOG_RE.test(text)) {
      logger.warn('Left a spend confirmation dialog untouched (spending not authorised)', { text });
      continue;
    }

    const boxes = dialog.locator('input[type="checkbox"]:not(:checked), [role="checkbox"][aria-checked="false"]');
    const boxCount = await boxes.count();
    for (let b = 0; b < boxCount; b += 1) {
      await boxes.nth(b).click({ force: true }).catch(() => {});
    }

    const buttons = dialog.locator('button');
    const texts = await buttons.allTextContents();
    const index = texts.findIndex((t) => isConfirmText(t, allowSpend));
    if (index === -1) continue;
    await buttons.nth(index).click();
    await page.waitForTimeout(800);
    logger.info('Accepted Flow dialog', { text });
    accepted.push(text);
  }
  return accepted;
}

/** How many visible confirm-looking buttons exist, for diffing after a click. */
export async function countConfirmButtons(page) {
  const texts = await page.locator('button:visible').allTextContents().catch(() => []);
  return texts.filter((t) => isConfirmText(t)).length;
}

/** Click a confirm button that appeared after `baseline` (Flow agent "Accept?" flow). */
export async function clickNewConfirmButton(page, baseline) {
  const buttons = page.locator('button:visible');
  const texts = await buttons.allTextContents().catch(() => []);
  const indexes = texts.map((t, i) => (isConfirmText(t) ? i : -1)).filter((i) => i >= 0);
  // Only reached after Generate was clicked with auto_confirm=true.
  if (indexes.length <= baseline) return null;
  // New controls render after the existing ones; the last one is the newest.
  const index = indexes[indexes.length - 1];
  await buttons.nth(index).click();
  await page.waitForTimeout(800);
  return texts[index].trim();
}

async function waitForUploadedRow(page, name, rowsBefore, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await acceptBlockingDialogs(page);
    const state = await page.evaluate(({ picker, name }) => {
      const rows = [...document.querySelectorAll(`${picker} [role="option"]`)];
      const matches = rows
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => (row.querySelector('.asset-title')?.textContent || '').trim() === name);
      const first = matches[0];
      const ready = !!first && !!first.row.querySelector('img[src]');
      return { open: !!document.querySelector(picker), count: matches.length, index: first ? first.index : -1, ready };
    }, { picker: PICKER, name });
    if (state.count > rowsBefore && state.ready) return state.index;
    await page.waitForTimeout(1000);
  }
  return -1;
}

async function openPicker(page) {
  await page.locator(`${PROMPT_BOX} button[aria-haspopup="true"]`).filter({ hasText: /^add$/ }).first().click();
  await page.locator(PICKER).first().waitFor({ state: 'visible', timeout: 10000 });
}

async function countRowsTitled(page, name) {
  return page.evaluate(({ picker, name }) => [...document.querySelectorAll(`${picker} [role="option"] .asset-title`)]
    .filter((el) => el.textContent.trim() === name).length, { picker: PICKER, name });
}

/**
 * Upload each local image through the ingredient picker and attach it to the
 * prompt as an ingredient chip. One file at a time, so every chip can be
 * checked and a failure names its file.
 *
 * @returns {Promise<{attached: string[], dialogs: string[]}>}
 */
export async function attachReferenceImages(page, files) {
  const attached = [];
  const dialogs = [];
  for (const file of files) {
    const name = path.basename(file);
    const chipsBefore = await countIngredientChips(page);

    await openPicker(page);
    const rowsBefore = await countRowsTitled(page, name);
    const picker = page.locator(PICKER).first();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 10000 }),
      picker.locator('button').filter({ hasText: /^upload/ }).first().click(),
    ]);
    await chooser.setFiles(file);
    logger.info('Reference image sent to Flow', { file });

    // A rights/consent dialog may appear and close the picker; reopen it.
    dialogs.push(...(await acceptBlockingDialogs(page)));
    if (!(await picker.isVisible().catch(() => false))) await openPicker(page);

    const index = await waitForUploadedRow(page, name, rowsBefore, 90000);
    if (index === -1) {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, `Reference image ${name} did not finish uploading.`, { file });
    }
    await picker.locator('[role="option"]').nth(index).click();
    await page.waitForTimeout(500);
    await picker.locator('button').filter({ hasText: ADD_TO_PROMPT_RE }).first().click();

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && (await countIngredientChips(page)) <= chipsBefore) {
      dialogs.push(...(await acceptBlockingDialogs(page)));
      await page.waitForTimeout(500);
    }
    if ((await countIngredientChips(page)) <= chipsBefore) {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
        `Reference image ${name} was uploaded but never appeared as an ingredient of the prompt.`, { file });
    }
    attached.push(file);
  }
  // Dialogs steal focus; hand it back to the editor.
  await promptEditor(page).click().catch(() => {});
  return { attached, dialogs };
}

/** Scroll the grid to the top, where Flow puts the newest media. */
export async function scrollGridToTop(page) {
  await page.evaluate(() => {
    let node = document.querySelector('flow-grid-tile-container');
    while (node) {
      if (node.scrollTop > 0) node.scrollTop = 0;
      node = node.parentElement;
    }
  }).catch(() => {});
}

/** Every video tile in page order, with its media key and video URL if mounted. */
export async function readVideoTiles(page) {
  const raw = await page.evaluate(() => [...document.querySelectorAll('flow-video-tile')].map((tile) => {
    const video = tile.querySelector('video');
    const img = tile.querySelector('img');
    const videoUrl = video ? (video.currentSrc || video.getAttribute('src') || null) : null;
    return { src: videoUrl || (img && img.getAttribute('src')) || null, videoUrl };
  })).catch(() => []);
  return raw.map((t, index) => ({ ...t, index, key: mediaKey(t.src) }));
}

/**
 * The tile shows a thumbnail until hovered; hovering mounts the <video>
 * whose src is the playable mp4 URL (redirects to googlevideo.com).
 */
export async function resolveVideoUrl(page, key) {
  const tiles = await readVideoTiles(page);
  const tile = tiles.find((t) => t.key === key);
  if (!tile) return null;
  if (tile.videoUrl) return tile.videoUrl;
  await page.locator('flow-video-tile').nth(tile.index).hover();
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await page.waitForTimeout(500);
    const now = (await readVideoTiles(page)).find((t) => t.key === key);
    if (now && now.videoUrl) return now.videoUrl;
  }
  return null;
}

/**
 * Text from the places Flow reports problems: dialogs, alerts, snackbars and
 * tiles that hold no finished media. Scanning the whole body would match the
 * user's own prompt or a tile title that happens to say "limit".
 */
export async function readStatusText(page) {
  return page.evaluate((dialogs) => {
    const parts = [...document.querySelectorAll(
      `${dialogs}, [role="alert"], [role="status"], mat-snack-bar-container, .mat-mdc-snack-bar-container`
    )].map((el) => el.innerText || '');
    for (const tile of document.querySelectorAll('flow-grid-tile-container')) {
      if (!tile.querySelector('img[src], video[src]')) parts.push(tile.innerText || '');
    }
    return parts.join('\n');
  }, DIALOGS).catch(() => '');
}
