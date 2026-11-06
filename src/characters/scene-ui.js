import { logger } from '../utils/logger.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { iconNames } from '../browser/selectors.js';
import { renameEditableTitle } from '../navigation/character-rename.js';
import { openProjectGrid } from '../video/flow-video-ui.js';
import { isSceneUrl } from './scene-rules.js';

/**
 * Browser side of Flow scenes (live es-419 DOM, 2026-11-06).
 *
 * A scene is a named video timeline. The project header's add menu
 * (flow-tile-view-header button[aria-haspopup=menu] "add") offers
 * "play_movies Nueva escena", which creates an empty scene at once, for free,
 * and opens /project/<id>/scene/<sid>:
 *   flow-scene-builder
 *     flow-editor-header flow-editable-text input   scene name
 *     flow-scene-timeline button "add"              add a clip (videos/uploads)
 *     flow-edit-video-prompt-box                    Omni video model; its
 *       editor stays contenteditable=false ("Selecciona un clip para editar")
 *       until a clip exists, and generating a clip costs video credits.
 * "Escenas" in the sidebar is only a filter of the project grid.
 */

const ADD_MENU_BUTTON = 'flow-tile-view-header button[aria-haspopup="menu"]';
const SCENE_BUILDER = 'flow-scene-builder';

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function clickAddMenuItem(page, key) {
  const button = page.locator(ADD_MENU_BUTTON).filter({ hasText: /^\s*add\s*$/ }).first();
  await button.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  if (!(await button.isVisible().catch(() => false))) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'The project header has no add menu.');
  }
  await button.click();

  const icons = iconNames(key).map(escapeRegex).join('|');
  const item = page.locator('[role="menuitem"]').filter({ hasText: new RegExp(`^\\s*(?:${icons})`) }).first();
  await item.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (!(await item.isVisible().catch(() => false))) {
    await page.keyboard.press('Escape');
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, `The project add menu has no "${key}" item.`);
  }
  await item.click();
}

/**
 * Create an empty scene in the current project and give it `name`.
 * Generates nothing.
 */
export async function createScene(page, { name }) {
  await openProjectGrid(page);
  await clickAddMenuItem(page, 'newScene');

  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && !isSceneUrl(page.url())) await page.waitForTimeout(500);
  const builder = page.locator(SCENE_BUILDER).first();
  await builder.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  if (!isSceneUrl(page.url()) || !(await builder.isVisible().catch(() => false))) {
    const screenshot = await takeScreenshot(page, 'scene-not-created');
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
      `Flow did not open a new scene (at ${page.url()}).`, { screenshot });
  }
  const sceneUrl = page.url();
  logger.info('Scene created', { sceneUrl });

  const renamed = await renameEditableTitle(page, SCENE_BUILDER, name);
  const sceneName = ((await page.locator(`${SCENE_BUILDER} flow-editable-text input`).first()
    .inputValue().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  const promptEditable = (await page.locator('flow-edit-video-prompt-box div[role="textbox"]').first()
    .getAttribute('contenteditable').catch(() => null)) === 'true';

  return {
    sceneUrl,
    sceneId: sceneUrl.split('/scene/')[1]?.split(/[/?#]/)[0] || null,
    sceneName,
    renamed,
    promptEditable,
  };
}
