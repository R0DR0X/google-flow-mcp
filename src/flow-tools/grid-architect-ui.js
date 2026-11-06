import { logger } from '../utils/logger.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { chooseMediaInDialog } from '../video/flow-video-ui.js';
import { assertOnTool } from './tools-ui.js';

/**
 * Grid Architect's own UI, inside the tool frame (live, 2026-11-06):
 *
 *   intro modal, button "Start Architecting"       shown on every load
 *   button "Engine<value>"  → option buttons "Nano Banana 2", "Nano Banana Pro"
 *   button "Format Ratio<value>" → "1:1", "16:9", "9:16", "4:3", "3:4"
 *   button "Visual Logic<value>" → "Style from References", "Cinematic Movie"…
 *   three icon-only layout buttons: 2x2 (4 shots), 3x3 (9 shots), list
 *   button "Unified Theme…" → one textarea "E.g. High-fashion editorial…"
 *   button "Sequence…"      → one textarea "Shot details..." per shot
 *   "Global References" + button → Flow's media dialog on the top page
 *   button "Generate"
 *   footer of the page: "Esta herramienta puede consumir créditos" (no number)
 */

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();

const visibleButtonTexts = async (frame) => (await frame.locator('button:visible').allTextContents().catch(() => [])).map(squash);

export async function dismissIntro(page, frame) {
  const start = frame.locator('button').filter({ hasText: /^\s*Start Architecting\s*$/i }).first();
  if (await start.isVisible().catch(() => false)) {
    await start.click();
    await page.waitForTimeout(1000);
  }
}

function dropdown(frame, label) {
  return frame.locator('button').filter({ hasText: new RegExp(`^\\s*${escapeRegex(label)}`, 'i') }).first();
}

/** The value a dropdown shows ("EngineNano Banana 2" → "Nano Banana 2"). */
export async function readDropdown(frame, label) {
  const text = squash(await dropdown(frame, label).textContent().catch(() => ''));
  return squash(text.replace(new RegExp(`^${escapeRegex(label)}`, 'i'), '')) || null;
}

/**
 * Pick `value` in one of the applet's dropdowns. Fails naming the offered
 * values when it is not one of them.
 */
async function selectDropdown(page, frame, label, value) {
  if ((await readDropdown(frame, label)) === value) return;
  const before = new Set(await visibleButtonTexts(frame));
  await dropdown(frame, label).click();
  await page.waitForTimeout(600);
  const option = frame.locator('button:visible').filter({ hasText: new RegExp(`^\\s*${escapeRegex(value)}\\s*$`) }).first();
  if (!(await option.isVisible().catch(() => false))) {
    const offered = (await visibleButtonTexts(frame)).filter((t) => t && !before.has(t));
    await dropdown(frame, label).click().catch(() => {});
    throw new FlowError(ErrorCodes.INVALID_PARAMS,
      `Grid Architect has no ${label} "${value}". Offered: ${offered.join(', ') || 'none'}.`, { offered });
  }
  await option.click();
  await page.waitForTimeout(600);
  const shown = await readDropdown(frame, label);
  if (shown !== value) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, `Grid Architect's ${label} shows "${shown}" after choosing "${value}".`);
  }
}

async function selectMode(page, frame, mode) {
  const label = mode === 'sequence' ? /^\s*Sequence/i : /^\s*Unified Theme/i;
  const button = frame.locator('button').filter({ hasText: label }).first();
  if (!(await button.isVisible().catch(() => false))) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, `Grid Architect shows no ${mode} mode button.`);
  }
  await button.click();
  await page.waitForTimeout(800);
}

/** Layout buttons are icon-only and, unlike the other icon buttons, carry no lucide icon. */
async function selectLayout(page, frame, shotBoxes) {
  const layouts = frame.locator('button:visible:not(:has(svg[class*="lucide"]))').filter({ hasNotText: /\S/ });
  const index = shotBoxes > 4 ? 1 : 0;
  if ((await layouts.count()) <= index) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'Grid Architect shows no grid layout buttons.');
  }
  await layouts.nth(index).click();
  await page.waitForTimeout(800);
}

async function fillTextarea(field, text) {
  await field.fill(text);
  if (squash(await field.inputValue()) !== squash(text)) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'Text did not land in Grid Architect.');
  }
}

async function countReferences(frame) {
  return frame.evaluate(() => {
    const label = [...document.querySelectorAll('span')].find((s) => /^\s*global references\s*$/i.test(s.textContent));
    const section = label?.parentElement?.parentElement;
    return section ? section.querySelectorAll('img').length : 0;
  }).catch(() => 0);
}

async function addReferences(page, frame, files) {
  const added = [];
  const reused = [];
  for (const file of files) {
    const before = await countReferences(frame);
    const plus = frame.locator('xpath=//span[normalize-space()="Global References"]/../following-sibling::div//button').first();
    if (!(await plus.isVisible().catch(() => false))) {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'Grid Architect shows no Global References button.');
    }
    await plus.click();
    const result = await chooseMediaInDialog(page, file);
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && (await countReferences(frame)) <= before) await page.waitForTimeout(500);
    if ((await countReferences(frame)) <= before) {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, `Reference ${file} never appeared in Grid Architect's Global References.`, { file });
    }
    added.push(file);
    if (result.reused) reused.push(file);
  }
  return { added, reused };
}

/**
 * Set Grid Architect up as `plan` says (see planGridArchitect). Every field
 * is inside the tool frame; the tab is checked to still be on the tool before
 * any text goes in.
 * @returns {Promise<{engine: string|null, ratio: string|null, visualLogic: string|null,
 *   references: {added: string[], reused: string[]}}>}
 */
export async function stageGridArchitect(page, frame, { projectId, toolId }, plan) {
  await dismissIntro(page, frame);
  if (plan.engine) await selectDropdown(page, frame, 'Engine', plan.engine);
  if (plan.ratio) await selectDropdown(page, frame, 'Format Ratio', plan.ratio);
  if (plan.visualLogic) await selectDropdown(page, frame, 'Visual Logic', plan.visualLogic);

  await selectMode(page, frame, plan.mode);
  await assertOnTool(page, projectId, toolId);
  if (plan.mode === 'sequence') {
    await selectLayout(page, frame, plan.shotBoxes);
    const boxes = frame.locator('textarea');
    const count = await boxes.count();
    if (count < plan.shots.length) {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
        `Grid Architect shows ${count} shot boxes for ${plan.shots.length} shot prompts.`);
    }
    for (let i = 0; i < plan.shots.length; i += 1) await fillTextarea(boxes.nth(i), plan.shots[i]);
  } else {
    const themeBox = frame.locator('textarea');
    if ((await themeBox.count()) !== 1) {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'Grid Architect does not show its single theme box.');
    }
    await fillTextarea(themeBox.first(), plan.theme);
  }

  const references = plan.references.length > 0
    ? await addReferences(page, frame, plan.references)
    : { added: [], reused: [] };
  logger.info('Grid Architect staged', { mode: plan.mode, shots: plan.shots.length, references: references.added.length });

  return {
    engine: await readDropdown(frame, 'Engine'),
    ratio: await readDropdown(frame, 'Format Ratio'),
    visualLogic: await readDropdown(frame, 'Visual Logic'),
    references,
  };
}

/** Texts that could state a cost: the tool frame and any dialog on the page. */
export async function readCostTexts(page, frame) {
  const frameText = await frame.evaluate(() => document.body.innerText).catch(() => '');
  const dialogs = await page.locator('[role="dialog"], [role="alertdialog"], mat-dialog-container').allInnerTexts().catch(() => []);
  return [frameText, ...dialogs];
}

async function countFrameImages(frame) {
  return frame.evaluate(() => [...document.querySelectorAll('img')]
    .filter((img) => img.naturalWidth > 0 && /^(?:https?|blob|data):/.test(img.currentSrc || img.src)).length).catch(() => 0);
}

/**
 * Press Grid Architect's own Generate (the caller has run the cost check) and
 * wait for new images in the tool, up to timeoutMs.
 * @returns {Promise<{newImages: number, finished: boolean}>}
 */
export async function runGridArchitect(page, frame, { projectId, toolId }, timeoutMs = 180000) {
  const generate = frame.locator('button').filter({ hasText: /^\s*Generate\s*$/i }).first();
  if (!(await generate.isVisible().catch(() => false))) {
    throw new FlowError(ErrorCodes.GENERATION_BUTTON_DISABLED, 'Grid Architect shows no Generate button.');
  }
  if (await generate.isDisabled().catch(() => true)) {
    throw new FlowError(ErrorCodes.GENERATION_BUTTON_DISABLED, 'Grid Architect keeps its Generate button disabled.');
  }
  await assertOnTool(page, projectId, toolId);
  const before = await countFrameImages(frame);
  logger.info('Clicking Grid Architect Generate (image engine, no credit cost shown)');
  await generate.click();

  const deadline = Date.now() + timeoutMs;
  let newImages = 0;
  while (Date.now() < deadline) {
    await page.waitForTimeout(3000);
    newImages = Math.max(0, (await countFrameImages(frame)) - before);
    if (newImages > 0 && !(await generate.isDisabled().catch(() => false))) return { newImages, finished: true };
  }
  return { newImages, finished: false };
}
