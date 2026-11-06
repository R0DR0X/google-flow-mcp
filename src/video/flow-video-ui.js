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
 * Browser-side helpers for Flow's prompt box, in Video and Image mode
 * (flow.google.com, read off the live es-419 DOM on 2026-11-06).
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
 *     button[role=radio] "image…" / "videocam…" / "chrome_extension…" /
 *       "crop_16_9…" / "8 s" / "x1"             mat-button-toggles
 *     button[aria-haspopup=menu] "… arrow_drop_down" → [role=menuitem]
 *     "La generación usará N créditos"          cost of the staged settings
 *   In Image mode the chip reads "🍌 Nano Banana Pro crop_9_16 x1".
 *   flow-add-menu-popover-content              ingredient picker
 *     button "upload…"                         opens a native file chooser
 *     [role=option] .asset-title               one row per asset
 *   flow-video-tile                            a video in the project grid;
 *     img.thumbnail, swapped for <video src> on hover
 *   flow-image-tile                            an image in the project grid;
 *     flow-pending-tile while rendering, then
 *     img[src=flow-content.google/image/<uuid>?Expires=…]
 *
 * The previous UI (role=tab ids "trigger-VIDEO", a Slate editor) is gone;
 * the video and image paths drive the settings panel themselves.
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
// clicked when the caller passes allowSpend (video with auto_confirm=true).
const CONFIRM_TEXTS = [
  ...labelTexts('accept'),
  'Acepto', 'Entendido', 'I agree', 'Agree', 'Got it',
].map((t) => t.toLowerCase());
const SPEND_TEXTS = ['Continuar', 'Generar', 'Sí', 'Continue', 'Generate', 'Yes'].map((t) => t.toLowerCase());

// A dialog that talks about credits or generating is a spend confirmation.
const SPEND_DIALOG_RE = /cr[ée]dit|generat|generaci|gerar/i;

/** Whether an accepted dialog's text reads as a credit/spend confirmation. */
export function isSpendDialogText(text) {
  return SPEND_DIALOG_RE.test(String(text || ''));
}

const isConfirmText = (text, allowSpend = false) => {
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
 * Close any popover or menu left open (a view-settings popover, a project
 * menu). Its transparent backdrop swallows every click on the prompt box.
 */
export async function dismissOverlays(page) {
  const backdrop = page.locator('.cdk-overlay-backdrop-showing');
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if ((await backdrop.count().catch(() => 0)) === 0) return;
    await page.mouse.move(1, 1);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
  }
  if ((await backdrop.count().catch(() => 0)) > 0) {
    await backdrop.first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(500);
  }
}

/**
 * Leave the project on its grid. Generating from a scene editor
 * (/project/<id>/edit/<scene>) would add a clip there, and the new media would
 * never appear as a grid tile.
 */
export async function openProjectGrid(page) {
  await dismissOverlays(page);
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
  await dismissOverlays(page);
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

function modelMenuButton(panel) {
  return panel.locator('button[aria-haspopup="menu"]').filter({ hasText: 'arrow_drop_down' }).first();
}

/**
 * The model options that can serve `model`, read off the open menu.
 * Throws MODEL_NOT_AVAILABLE naming what Flow offers when there are none.
 */
async function modelMenuCandidates(page, items, model, kind) {
  const optionTexts = (await items.allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim());
  const candidates = modelCandidates(model, optionTexts);
  if (candidates.length === 0) {
    await page.keyboard.press('Escape');
    const offered = optionTexts.map(stripLeadingIcon);
    throw new FlowError(ErrorCodes.MODEL_NOT_AVAILABLE,
      `Flow does not offer ${kind} model "${model}". Offered: ${offered.join(', ')}`,
      { requested: model, offered });
  }
  return candidates;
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
  const candidates = await modelMenuCandidates(page, items, model, 'video');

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

const MODE_RADIOS = { video: /^videocam/, image: /^image/ };

/**
 * Open the settings panel, switch it to `mode`, run `configure(panel)`, then
 * set ratio and quantity and read back model and cost. The panel is closed
 * whatever happens.
 *
 * @returns {{ modelShown: string, creditEstimate: number|null }}
 */
async function withSettingsPanel(page, { mode, ratio, quantity }, configure) {
  await settingsChip(page).click();
  const panel = page.locator(SETTINGS_PANEL).first();
  await panel.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  if (!(await panel.isVisible().catch(() => false))) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'Flow\'s generation settings panel did not open.');
  }

  const label = mode === 'video' ? 'Video' : 'Image';
  try {
    if (!(await selectRadio(panel, MODE_RADIOS[mode]))) {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, `Could not switch Flow to ${label} mode.`);
    }

    const menuBtn = modelMenuButton(panel);
    await configure(panel, menuBtn);

    const ratioIcon = RATIO_ICONS[ratio];
    if (!ratioIcon || !(await selectRadio(panel, new RegExp(`^${ratioIcon}(?!_)`)))) {
      throw new FlowError(ErrorCodes.RATIO_NOT_AVAILABLE,
        `Flow does not offer ratio ${ratio} for this ${mode} model.`);
    }

    if (!(await selectRadio(panel, new RegExp(`^x${quantity}$`)))) {
      logger.warn(`Could not set ${mode} quantity`, { quantity });
    }

    const modelShown = modelNameFromButton(await menuBtn.textContent().catch(() => ''));
    const creditEstimate = parseCreditEstimate(await panel.innerText().catch(() => ''));
    logger.info(`${label} settings staged`, { modelShown, creditEstimate });
    return { modelShown, creditEstimate };
  } finally {
    await closeSettingsPanel(page);
  }
}

/**
 * Re-read Flow's cost of what is staged now ("La generación usará N
 * créditos") without changing any setting. Ingredients are attached after the
 * settings were chosen, so the estimate read then may be out of date.
 * @returns {Promise<number|null>}
 */
export async function readCreditEstimate(page) {
  await settingsChip(page).click();
  const panel = page.locator(SETTINGS_PANEL).first();
  await panel.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  try {
    if (!(await panel.isVisible().catch(() => false))) return null;
    return parseCreditEstimate(await panel.innerText().catch(() => ''));
  } finally {
    await closeSettingsPanel(page);
  }
}

/**
 * Drive the settings panel: Video mode, model + duration, Ingredients
 * sub-mode, ratio, quantity. Order matters — switching model changes which
 * durations exist (Veo 3.1 shows none, it is fixed at 8 s).
 *
 * @returns {{ modelShown: string, creditEstimate: number|null }}
 */
export async function configureVideoSettings(page, { model, ratio, duration, quantity, useIngredients }) {
  return withSettingsPanel(page, { mode: 'video', ratio, quantity }, async (panel, menuBtn) => {
    // Model: always picked from the menu, so "Omni Flash" resolves the same
    // way whatever version happens to be selected now.
    await selectModelForDuration(page, panel, menuBtn, model, duration);

    if (useIngredients && !(await selectRadio(panel, /^chrome_extension/))) {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
        'Could not switch Flow to Ingredients, which reference images need.');
    }
  });
}

/**
 * Drive the settings panel for an image: Image mode, model, ratio, quantity.
 *
 * @returns {{ modelShown: string, creditEstimate: number|null }}
 */
export async function configureImageSettings(page, { model, ratio, quantity }) {
  return withSettingsPanel(page, { mode: 'image', ratio, quantity }, async (panel, menuBtn) => {
    const items = await openModelMenu(page, menuBtn);
    const [option] = await modelMenuCandidates(page, items, model, 'image');
    // Whole-text match: "Nano Banana 2" must not click "Nano Banana 2 Lite".
    const exact = new RegExp(`^\\s*${option.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
    await items.filter({ hasText: exact }).first().click();
    await page.waitForTimeout(900);
  });
}

/**
 * Accept any blocking dialog (upload rights/consent, and — only with
 * allowSpend — one credit confirmation): tick its checkboxes, then click its
 * confirming button. A second spend dialog in the same sweep is left alone.
 * @returns {Promise<string[]>} the text of each dialog accepted
 */
export async function acceptBlockingDialogs(page, { allowSpend = false } = {}) {
  const accepted = [];
  let spendAllowed = allowSpend;
  const dialogs = page.locator(DIALOGS);
  const count = await dialogs.count();
  for (let i = 0; i < count; i += 1) {
    const dialog = dialogs.nth(i);
    if (!(await dialog.isVisible().catch(() => false))) continue;
    const text = ((await dialog.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').slice(0, 200);
    const spend = isSpendDialogText(text);
    if (spend && !spendAllowed) {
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
    const index = texts.findIndex((t) => isConfirmText(t, spendAllowed));
    if (index === -1) continue;
    await buttons.nth(index).click();
    await page.waitForTimeout(800);
    logger.info('Accepted Flow dialog', { text });
    accepted.push(text);
    if (spend) spendAllowed = false;
  }
  return accepted;
}

/**
 * How many visible confirm-looking buttons exist, for diffing after a click.
 * Pass the same allowSpend as the clickNewConfirmButton it is a baseline for.
 */
export async function countConfirmButtons(page, { allowSpend = false } = {}) {
  const texts = await page.locator('button:visible').allTextContents().catch(() => []);
  return texts.filter((t) => isConfirmText(t, allowSpend)).length;
}

/**
 * Click a confirm button that appeared after `baseline` (Flow agent "Accept?"
 * flow). Buttons that spend ("Generar", "Continuar"…) count only with
 * allowSpend, which only the paid video path passes.
 */
export async function clickNewConfirmButton(page, baseline, { allowSpend = false } = {}) {
  const buttons = page.locator('button:visible');
  const texts = await buttons.allTextContents().catch(() => []);
  const indexes = texts.map((t, i) => (isConfirmText(t, allowSpend) ? i : -1)).filter((i) => i >= 0);
  if (indexes.length <= baseline) return null;
  // New controls render after the existing ones; the last one is the newest.
  const index = indexes[indexes.length - 1];
  await buttons.nth(index).click();
  await page.waitForTimeout(800);
  return texts[index].trim();
}

// How long an upload may take to show up in the picker before it counts as
// stuck. Flow sometimes never finishes a re-upload of an image it already
// holds; waiting longer only delayed the same failure.
export const UPLOAD_TIMEOUT_MS = 30000;
// How long a picked existing row may take to become an ingredient chip.
const REUSE_CHIP_TIMEOUT_MS = 10000;

// A row can keep its placeholder icon until it is selected: seen live
// 2026-11-06 on a re-upload of an image Flow already held, whose thumbnail
// only loaded once the row was clicked. Such a row is used after this long.
const ROW_THUMBNAIL_GRACE_MS = 5000;

async function waitForUploadedRow(page, name, rowsBefore, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let firstSeen = null;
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
    if (state.count > rowsBefore) {
      if (state.ready) return state.index;
      firstSeen ??= Date.now();
      if (Date.now() - firstSeen >= ROW_THUMBNAIL_GRACE_MS) return state.index;
    }
    await page.waitForTimeout(1000);
  }
  return -1;
}

async function openPicker(page) {
  await page.locator(`${PROMPT_BOX} button[aria-haspopup="true"]`).filter({ hasText: /^add$/ }).first().click();
  await page.locator(PICKER).first().waitFor({ state: 'visible', timeout: 10000 });
}

/**
 * Index of the picker row titled exactly `name`, or -1: the first (newest)
 * one whose thumbnail has loaded, else the first one at all, since Flow may
 * show an asset's thumbnail only once its row is selected.
 * @param {{title: string, ready: boolean}[]} rows
 */
export function findAssetRow(rows, name) {
  const ready = rows.findIndex((row) => row.title === name && row.ready);
  return ready !== -1 ? ready : rows.findIndex((row) => row.title === name);
}

async function readPickerRows(page) {
  return page.evaluate((picker) => [...document.querySelectorAll(`${picker} [role="option"]`)].map((row) => ({
    title: (row.querySelector('.asset-title')?.textContent || '').trim(),
    ready: !!row.querySelector('img[src]'),
  })), PICKER).catch(() => []);
}

/**
 * Type into the picker's own search box ("Buscar activos"). The asset list is
 * virtualised, so an older upload is only in the DOM once the list is
 * filtered down to it. fill() presses no key, so nothing is submitted.
 */
async function searchPicker(page, text) {
  const search = page.locator(`${PICKER} input`).first();
  if (!(await search.isVisible().catch(() => false))) return;
  await search.fill(text);
  await page.waitForTimeout(800);
}

async function findExistingRow(page, name) {
  await searchPicker(page, name);
  const deadline = Date.now() + 3000;
  for (;;) {
    const index = findAssetRow(await readPickerRows(page), name);
    if (index !== -1 || Date.now() >= deadline) return index;
    await page.waitForTimeout(500);
  }
}

/** Select picker row `index` and confirm it with "Add to prompt" if Flow asks. */
async function addPickerRow(page, index) {
  const picker = page.locator(PICKER).first();
  await picker.locator('[role="option"]').nth(index).click();
  await page.waitForTimeout(500);
  const addBtn = picker.locator('button').filter({ hasText: ADD_TO_PROMPT_RE }).first();
  if (await addBtn.isVisible().catch(() => false)) await addBtn.click();
}

/** Wait up to `timeoutMs` for more than `before` ingredient chips. */
async function waitForNewChip(page, before, timeoutMs, dialogs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await countIngredientChips(page)) > before) return true;
    dialogs.push(...(await acceptBlockingDialogs(page)));
    await page.waitForTimeout(500);
  }
  return (await countIngredientChips(page)) > before;
}

/**
 * Upload `file` through the open picker. Flow has shown two behaviours: the
 * upload attaches the file as a chip by itself (seen 2026-11-06 17:51), or the
 * file lands as a picker row that has to be selected and confirmed with "Add
 * to prompt". Both are handled; an upload that shows neither within
 * timeoutMs fails.
 */
async function uploadThroughPicker(page, file, chipsBefore, dialogs, timeoutMs) {
  const name = path.basename(file);
  const picker = page.locator(PICKER).first();
  await searchPicker(page, '');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 10000 }),
    picker.locator('button').filter({ hasText: /^upload/ }).first().click(),
  ]);
  await chooser.setFiles(file);
  logger.info('Reference image sent to Flow', { file });

  // A rights/consent dialog may appear and close the picker.
  dialogs.push(...(await acceptBlockingDialogs(page)));
  if (await waitForNewChip(page, chipsBefore, 5000, dialogs)) return;

  if (!(await picker.isVisible().catch(() => false))) await openPicker(page);
  const index = await waitForUploadedRow(page, name, 0, timeoutMs);
  if ((await countIngredientChips(page)) > chipsBefore) return;
  if (index === -1) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
      `Reference image ${name} did not finish uploading within ${Math.round(timeoutMs / 1000)} s. ` +
      'Nothing was generated. If the project already holds this image under another name, ' +
      'reference it by that name with "ingredients" instead.', { file });
  }
  await addPickerRow(page, index);
  await waitForNewChip(page, chipsBefore, 15000, dialogs);
}

/**
 * Attach each local image to the prompt as an ingredient chip. One file at a
 * time, so every chip can be checked and a failure names its file.
 *
 * An image whose file name is already a finished asset of the project is
 * picked from the picker instead of uploaded again: re-uploading an image
 * Flow already holds sometimes never finishes. Only when picking it attaches
 * nothing is the file uploaded.
 *
 * @returns {Promise<{attached: string[], reused: string[], dialogs: string[]}>}
 */
export async function attachReferenceImages(page, files, { uploadTimeoutMs = UPLOAD_TIMEOUT_MS } = {}) {
  const attached = [];
  const reused = [];
  const dialogs = [];
  for (const file of files) {
    const name = path.basename(file);
    const chipsBefore = await countIngredientChips(page);
    const picker = page.locator(PICKER).first();

    await openPicker(page);
    let picked = false;
    const existing = await findExistingRow(page, name);
    if (existing !== -1) {
      logger.info('Reference image already in the project; picking it instead of uploading again', { file });
      await addPickerRow(page, existing);
      picked = await waitForNewChip(page, chipsBefore, REUSE_CHIP_TIMEOUT_MS, dialogs);
      if (!picked) logger.warn('Picking the existing asset attached nothing; uploading the file', { file });
    }
    if (!picked) {
      if (!(await picker.isVisible().catch(() => false))) await openPicker(page);
      await uploadThroughPicker(page, file, chipsBefore, dialogs, uploadTimeoutMs);
    }

    if (await picker.isVisible().catch(() => false)) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
    }
    if ((await countIngredientChips(page)) <= chipsBefore) {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
        `Reference image ${name} was ${picked ? 'picked' : 'uploaded'} but never appeared as an ingredient of the prompt.`, { file });
    }
    attached.push(file);
    if (picked) reused.push(file);
  }
  // Dialogs steal focus; hand it back to the editor.
  await promptEditor(page).click().catch(() => {});
  return { attached, reused, dialogs };
}

// Confirm button of Flow's media dialog ("Seleccionar contenido multimedia"),
// which tools such as Grid Architect open for their reference slots.
const ADD_MEDIA_RE = /^\s*(?:Agregar contenido multimedia|Add media)\s*$/i;

/**
 * In Flow's media dialog, already open, select `file`: the project's existing
 * asset of that file name, else a fresh upload. Then confirm the dialog.
 * The caller checks that the tool received it.
 * @returns {Promise<{reused: boolean}>}
 */
export async function chooseMediaInDialog(page, file, { uploadTimeoutMs = UPLOAD_TIMEOUT_MS } = {}) {
  const name = path.basename(file);
  const picker = page.locator(PICKER).first();
  await picker.waitFor({ state: 'visible', timeout: 10000 });

  let index = await findExistingRow(page, name);
  const reused = index !== -1;
  if (!reused) {
    await searchPicker(page, '');
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 10000 }),
      picker.locator('button').filter({ hasText: /^upload/ }).first().click(),
    ]);
    await chooser.setFiles(file);
    logger.info('Reference image sent to Flow', { file });
    index = await waitForUploadedRow(page, name, 0, uploadTimeoutMs);
    if (index === -1) {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
        `Reference image ${name} did not finish uploading within ${Math.round(uploadTimeoutMs / 1000)} s. Nothing was generated.`,
        { file });
    }
  }
  await picker.locator('[role="option"]').nth(index).click();
  await page.waitForTimeout(500);
  const confirm = page.locator('mat-dialog-container button').filter({ hasText: ADD_MEDIA_RE }).first();
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await picker.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
  return { reused };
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

/**
 * Every video tile in page order, with its video URL if mounted. Only a
 * finished video gets a key: no pending overlay, and either a mounted <video>
 * or a loaded thumbnail served over http(s). A tile still rendering shows a
 * placeholder, which must never pass for the finished video.
 */
export async function readVideoTiles(page) {
  const raw = await page.evaluate(() => [...document.querySelectorAll('flow-video-tile')].map((tile) => {
    const video = tile.querySelector('video');
    const img = tile.querySelector('img[src]');
    const videoUrl = video ? (video.currentSrc || video.getAttribute('src') || null) : null;
    const thumb = img ? (img.currentSrc || img.getAttribute('src') || null) : null;
    const thumbLoaded = !!thumb && /^https?:/.test(thumb) && img.naturalWidth > 0;
    const ready = !tile.querySelector('flow-pending-tile') && (!!videoUrl || thumbLoaded);
    return { src: videoUrl || thumb, videoUrl, ready };
  })).catch(() => []);
  return raw.map((t, index) => ({ ...t, index, key: t.ready ? mediaKey(t.src) : null }));
}

/**
 * Every image tile in page order. Only a finished image (no pending overlay,
 * pixels loaded) gets a key; `src` is its signed flow-content.google URL.
 */
export async function readImageTiles(page) {
  const raw = await page.evaluate(() => [...document.querySelectorAll('flow-image-tile')].map((tile) => {
    const img = tile.querySelector('img[src]');
    const ready = !!img && !tile.querySelector('flow-pending-tile') && img.naturalWidth > 0;
    return { src: img ? img.currentSrc || img.getAttribute('src') : null, mediaId: img?.dataset?.mediaId || null, ready };
  })).catch(() => []);
  return raw.map((t, index) => ({ ...t, index, key: t.ready ? mediaKey(t.src) : null }));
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
