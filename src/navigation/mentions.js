import { logger } from '../utils/logger.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { labelTexts } from '../browser/selectors.js';
import {
  cleanMentionOption,
  isMentionPickerOpen,
  findMentionRow,
  mentionTriggerText,
  addedTrailingChars,
} from '../characters/mention-rules.js';

// Typing "@" in Flow's ProseMirror prompt opens the ingredient picker
// (live es-419 DOM, 2026-11-06):
//   flow-add-menu-popover-content
//     input "Buscar activos"                 filters the rows
//     [role=option] .asset-title / .type-subtitle   one row per asset
// Clicking a row inserts <span class="mention-chip" data-mention-id=…> into
// the editor (plus an ingredient chip) and closes the picker; the "@" is
// replaced. Closing the picker with Escape drops the "@" as well. "@" only
// triggers at the start of a word: "warm light@" stays plain text.
// The header's own search box is never part of the picker.

const PICKER = 'flow-add-menu-popover-content';
const ROWS = `${PICKER} [role="option"]`;
const CHIPS = '[data-mention-id]';

const ADD_TO_PROMPT_RE = new RegExp(
  labelTexts('addToPrompt').map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'),
  'i',
);

async function readPicker(page) {
  return page.evaluate(({ picker }) => {
    const el = document.querySelector(picker);
    const visible = !!el && !!(el.offsetWidth || el.offsetHeight);
    const rows = el ? [...el.querySelectorAll('[role="option"]')] : [];
    return {
      pickerVisible: visible,
      searchInPicker: !!el && !!el.querySelector('input'),
      optionCount: rows.length,
      rows: rows.map((row) => ({
        title: row.querySelector('.asset-title')?.textContent ?? undefined,
        subtitle: row.querySelector('.type-subtitle')?.textContent ?? undefined,
        text: row.textContent || '',
      })),
    };
  }, { picker: PICKER }).catch(() => ({ pickerVisible: false, searchInPicker: false, optionCount: 0, rows: [] }));
}

async function editorHasFocus(editor) {
  return editor.evaluate((el) => el === document.activeElement || el.contains(document.activeElement))
    .catch(() => false);
}

const editorText = (editor) => editor.innerText().catch(() => '');

/** Remove what was typed onto `before` to open the picker (" @", "@" or " "). */
async function undoTrigger(page, editor, before) {
  const count = addedTrailingChars(before, await editorText(editor));
  if (count === 0) return;
  await editor.click();
  if (!(await editorHasFocus(editor))) return;
  await page.keyboard.press('Control+End');
  for (let i = 0; i < count; i += 1) await page.keyboard.press('Backspace');
}

/**
 * Type "@" as a new word at the end of the editor to open Flow's picker.
 * @returns {Promise<{open: boolean, before: string}>} whether the picker
 *   itself opened, and the prompt text from before the trigger
 */
export async function openMentionPopup(page, editor) {
  await editor.click();
  const before = await editorText(editor);
  if (!(await editorHasFocus(editor))) {
    logger.warn('The prompt editor did not take focus; "@" not typed');
    return { open: false, before };
  }
  await page.keyboard.press('Control+End');
  const trigger = mentionTriggerText(before);
  if (trigger.startsWith(' ')) await page.keyboard.insertText(' ');
  await page.keyboard.type('@', { delay: 30 });

  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    await page.waitForTimeout(300);
    if (isMentionPickerOpen(await readPicker(page))) return { open: true, before };
  }
  await undoTrigger(page, editor, before);
  return { open: false, before };
}

/**
 * Close the picker if it is open, then remove whatever is left of the
 * trigger typed onto `before`.
 */
export async function closeMentionPopup(page, editor, before) {
  if ((await readPicker(page)).pickerVisible) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }
  if (editor && before !== undefined) await undoTrigger(page, editor, before);
}

/**
 * Open the picker on the editor and read every reference it offers, without
 * selecting anything. Returns null when the picker did not open.
 * @returns {Promise<Array<{name: string, type: string, type_label: string}>|null>}
 */
export async function listMentionOptions(page, editor) {
  const { open, before } = await openMentionPopup(page, editor);
  if (!open) {
    logger.warn('@ picker did not open — could not list references');
    return null;
  }
  await page.waitForTimeout(800);
  const { rows } = await readPicker(page);
  await closeMentionPopup(page, editor, before);

  const seen = new Set();
  return rows.map(cleanMentionOption).filter((o) => {
    const key = `${o.type}:${o.name}`;
    if (!o.name || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Insert an "@name" reference to an existing project asset into the editor:
 * "@" → filter the picker by name → click the row with that exact title →
 * check a mention chip appeared. Never picks a different asset.
 * @returns {Promise<boolean>}
 */
export async function insertMentionReference(page, editor, name) {
  if (!name) return false;
  logger.info('Inserting @ mention reference', { name });
  const chipsBefore = await editor.locator(CHIPS).count();

  const { open, before } = await openMentionPopup(page, editor);
  if (!open) {
    await takeScreenshot(page, 'mention-picker-not-open');
    logger.warn('@ picker did not open', { name });
    return false;
  }

  const search = page.locator(`${PICKER} input`).first();
  if (await search.isVisible().catch(() => false)) {
    await search.fill(name);
    await page.waitForTimeout(1000);
  }

  const titles = (await readPicker(page)).rows.map((r) => r.title ?? cleanMentionOption(r).name);
  const index = findMentionRow(titles, name);
  if (index === -1) {
    await takeScreenshot(page, 'mention-not-found');
    await closeMentionPopup(page, editor, before);
    logger.warn('No asset with that name in the @ picker', { name, offered: titles.slice(0, 20) });
    return false;
  }
  await page.locator(ROWS).nth(index).click();

  // Older UIs keep the picker open with an "Add to prompt" button.
  await page.waitForTimeout(800);
  if ((await readPicker(page)).pickerVisible) {
    const add = page.locator(`${PICKER} button`).filter({ hasText: ADD_TO_PROMPT_RE }).first();
    if (await add.isVisible().catch(() => false)) await add.click();
  }

  const deadline = Date.now() + 4000;
  while (Date.now() < deadline && (await editor.locator(CHIPS).count()) <= chipsBefore) {
    await page.waitForTimeout(300);
  }
  const inserted = (await editor.locator(CHIPS).count()) > chipsBefore;
  if (!inserted) {
    await takeScreenshot(page, 'mention-chip-missing');
    await closeMentionPopup(page, editor, before);
    logger.warn('The @ reference was picked but no mention chip appeared', { name });
    return false;
  }
  logger.info('Mention chip inserted', { name });
  return true;
}

/**
 * Insert several "@name" references in turn.
 * @returns {Promise<{inserted: string[], failed: string[]}>}
 */
export async function insertMentionReferences(page, editor, names = []) {
  const inserted = [];
  const failed = [];
  for (const name of names) {
    if (!name) continue;
    const ok = await insertMentionReference(page, editor, name);
    if (ok) inserted.push(name); else failed.push(name);
  }
  return { inserted, failed };
}
