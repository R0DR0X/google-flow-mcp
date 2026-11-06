import { logger } from '../utils/logger.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { typeIntoFocusedTitle } from './project-navigator.js';

/**
 * Renaming a Flow character or scene (live es-419 DOM, 2026-11-06).
 *
 * After a character is created Flow opens /project/<id>/character/<cid>,
 * titled "Personaje sin título". The title is an
 * <input class="editable-text-input"> inside flow-editable-text in
 * flow-character-edit-header; flow-character-form holds a second name input
 * bound to the same value. A scene editor (/scene/<sid>) has the same
 * flow-editable-text title in its header.
 *
 * Enter is pressed only while focus is verifiably on that title input
 * (typeIntoFocusedTitle): Enter in a prompt editor submits a generation.
 */

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/**
 * Rename through the flow-editable-text title inside `scope`.
 * @returns {Promise<boolean>} true only when the title reads back as newName
 */
export async function renameEditableTitle(page, scope, newName) {
  const input = page.locator(`${scope} flow-editable-text input`).first();
  await input.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  if (!(await input.isVisible().catch(() => false))) return false;

  await input.click();
  await page.waitForTimeout(300);
  if (!(await typeIntoFocusedTitle(page, newName))) return false;
  await page.waitForTimeout(800);
  return squash(await input.inputValue().catch(() => '')) === squash(newName);
}

// Fallback: the name field of the character form. It commits on blur, so it
// is filled and left with Tab, never Enter.
async function renameViaNameField(page, newName) {
  const field = page.locator('flow-character-form input').first();
  if (!(await field.isVisible().catch(() => false))) return false;
  await field.click();
  const focused = await field.evaluate((el) => el === document.activeElement).catch(() => false);
  if (!focused) return false;
  await field.fill(newName);
  await page.keyboard.press('Tab');
  await page.waitForTimeout(800);
  return squash(await field.inputValue().catch(() => '')) === squash(newName);
}

/** The character name Flow shows on the character page, or null. */
export async function readCharacterName(page) {
  const value = await page.locator('flow-character-edit-header flow-editable-text input').first()
    .inputValue({ timeout: 2000 }).catch(() => null);
  return value === null ? null : squash(value);
}

/**
 * Rename the character open on /project/<id>/character/<cid>.
 * Best effort: false (logged, with a screenshot) when it could not be
 * verified, never thrown.
 */
export async function renameCharacterTitle(page, newName) {
  if (!newName) return false;
  logger.info('Renaming character...', { newName });
  await page.locator('flow-character-edit-page').first()
    .waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});

  try {
    if (await renameEditableTitle(page, 'flow-character-edit-header', newName)) {
      logger.info('Character renamed via its title', { newName });
      return true;
    }
    if (await renameViaNameField(page, newName)) {
      logger.info('Character renamed via its name field', { newName });
      return true;
    }
  } catch (err) {
    logger.warn('Character rename failed', { newName, error: err.message });
  }

  await takeScreenshot(page, 'character-rename-failed');
  logger.warn('Could not rename the character; its title could not be verified', { newName });
  return false;
}
