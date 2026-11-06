import { logger } from '../utils/logger.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { PROMPT_EDITOR_SELECTOR, iconNames } from '../browser/selectors.js';
import { extractProjectId } from '../navigation/project-navigator.js';
import { renameCharacterTitle, readCharacterName } from '../navigation/character-rename.js';
import {
  dismissOverlays,
  openProjectGrid,
  attachReferenceImages,
  acceptBlockingDialogs,
  countIngredientChips,
} from '../video/flow-video-ui.js';
import { checkCharacterCost, classifyCharactersView } from './character-rules.js';

/**
 * Browser side of Flow characters (live es-419 DOM, 2026-11-06).
 *
 *   /project/<id>/character                      new character form
 *     flow-character-page
 *       flow-create-character-footer
 *         flow-character-prompt-box > flow-base-prompt-box
 *           div[role=textbox] (ProseMirror)       "Describe tu personaje…"
 *           button "add"                         ingredient picker
 *           button "🍌 Nano Banana 2.1 arrow_drop_down"  image models only
 *           flow-generate-icon-button button     submits the character
 *         button "upload Subir"                  creates a character from an
 *                                                image at once; not used
 *   /project/<id>/character/<cid>                the created character
 *   project grid, sidebar "accessibility_new Personajes"
 *     filters the grid to flow-character-tile (.character-tile-name); with no
 *     characters it opens the new character form instead.
 *
 * The form is reached by URL, so nothing on the project grid is clicked and
 * the main prompt (and its Generate button) is never touched, however many
 * characters the project already has.
 */

const FORM_PAGE = 'flow-character-page';
const FORM_BOX = 'flow-create-character-footer flow-character-prompt-box';
const FORM_EDITOR = `${FORM_BOX} ${PROMPT_EDITOR_SELECTOR}`;
const FORM_SUBMIT = `${FORM_BOX} flow-generate-icon-button button`;
const NAV_LIST = 'flow-project-nav-list';
const DIALOGS = '[role="dialog"], [role="alertdialog"], mat-dialog-container';

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function projectRoot(page) {
  const url = new URL(page.url());
  const id = extractProjectId(url.pathname);
  if (!id) {
    throw new FlowError(ErrorCodes.FLOW_PAGE_NOT_FOUND, `The tab is not inside a Flow project: ${page.url()}`);
  }
  return { id, root: `${url.origin}/project/${id}` };
}

const onFormUrl = (url, id) => new RegExp(`/project/${escapeRegex(id)}/character/?$`).test(new URL(url).pathname);

/** Open the new character form of the current project. */
export async function openCharacterForm(page) {
  const { id, root } = projectRoot(page);
  await dismissOverlays(page);
  logger.info('Opening the new character form', { url: `${root}/character` });
  await page.goto(`${root}/character`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const editor = page.locator(FORM_EDITOR).first();
  await editor.waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});

  if (!onFormUrl(page.url(), id) || !(await editor.isVisible().catch(() => false))) {
    const screenshot = await takeScreenshot(page, 'character-form-not-found');
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
      `Flow's new character form did not open (at ${page.url()}).`, { screenshot });
  }
  // Only the character form's prompt box may be on the page: the shared
  // ingredient helpers address "the" prompt box.
  if ((await page.locator('flow-base-prompt-box').count()) !== 1) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'The new character form shows more than one prompt box.');
  }
  return editor;
}

async function readFormCost(page) {
  const modelText = await page.locator(`${FORM_BOX} button`).filter({ hasText: /arrow_drop_down/ }).first()
    .textContent().catch(() => '');
  const formText = await page.locator(FORM_PAGE).first().innerText().catch(() => '');
  const dialogText = (await page.locator(DIALOGS).allInnerTexts().catch(() => [])).join('\n');
  return checkCharacterCost({ modelText, pageText: `${formText}\n${dialogText}` });
}

/**
 * Fill the new character form: reference images as ingredients, then the
 * description. insertText adds no keystrokes, so no Enter can submit it.
 */
async function stageCharacterForm(page, { description, referenceImages }) {
  const editor = await openCharacterForm(page);

  const references = referenceImages.length > 0
    ? await attachReferenceImages(page, referenceImages)
    : { attached: [], dialogs: [] };

  await editor.click();
  await editor.fill('');
  await page.keyboard.insertText(description);
  await page.waitForTimeout(400);
  const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const shown = squash(await editor.textContent().catch(() => ''));
  if (!shown.includes(squash(description).slice(0, 40))) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
      'The description did not land in the character form.', { shown: shown.slice(0, 80) });
  }
  return references;
}

async function waitForCharacterPage(page, id, timeoutMs) {
  const created = new RegExp(`/project/${escapeRegex(id)}/character/[^/]+/?$`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (created.test(new URL(page.url()).pathname)) return true;
    await acceptBlockingDialogs(page).catch(() => []);
    await page.waitForTimeout(1000);
  }
  return created.test(new URL(page.url()).pathname);
}

/**
 * Create a character in the current project, or stage it.
 *
 * autoConfirm=false fills the form and stops. autoConfirm=true submits only
 * when Flow shows no credit cost (an image model and no estimate above 0),
 * then renames the new character. Never clicks anything outside the form.
 *
 * @param {import('playwright').Page} page - inside the target project
 * @param {{name: string, description: string, referenceImages: string[], autoConfirm: boolean}} request
 */
export async function createCharacter(page, { name, description, referenceImages, autoConfirm }) {
  const { id } = projectRoot(page);
  const references = await stageCharacterForm(page, { description, referenceImages });
  const cost = await readFormCost(page);
  const staged = {
    type: 'character',
    name,
    description,
    model: cost.model,
    credits_estimate: cost.credits,
    reference_images_attached: references.attached,
    ingredient_chips: await countIngredientChips(page),
    dialogs_accepted: references.dialogs,
  };
  logger.info('Character staged', { name, model: cost.model, free: cost.free, references: references.attached.length });

  if (!autoConfirm) {
    return {
      status: 'ready_for_confirmation',
      ...staged,
      credits_consumed: false,
      submit_is_free: cost.free,
      screenshot: await takeScreenshot(page, 'character-ready'),
      message: cost.free
        ? 'Character form filled in Flow; nothing was created. Call again with auto_confirm=true to create it.'
        : `Character form filled in Flow; nothing was created. Submitting would not be free: ${cost.reason}`,
    };
  }

  if (!cost.free) {
    const screenshot = await takeScreenshot(page, 'character-not-free');
    throw new FlowError(ErrorCodes.MANUAL_VERIFICATION_REQUIRED,
      `Refusing to create the character: ${cost.reason} The form is left filled for the owner to review.`,
      { model: cost.model, credits: cost.credits, screenshot });
  }

  // Re-check where we are right before the only click that creates anything.
  const submit = page.locator(FORM_SUBMIT).first();
  if (!onFormUrl(page.url(), id) || !(await submit.isVisible().catch(() => false))) {
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'The character form\'s submit button is not on screen.');
  }
  if (await submit.isDisabled().catch(() => true)) {
    await takeScreenshot(page, 'character-submit-disabled');
    throw new FlowError(ErrorCodes.GENERATION_BUTTON_DISABLED, 'Flow keeps the character submit button disabled.');
  }

  logger.info('Submitting the character form (image model, no credit cost)', { name, model: cost.model });
  await submit.click();
  if (!(await waitForCharacterPage(page, id, 45000))) {
    const screenshot = await takeScreenshot(page, 'character-not-created');
    throw new FlowError(ErrorCodes.GENERATION_TIMEOUT,
      'The character was submitted but Flow did not open it within 45 s.', { url: page.url(), screenshot });
  }

  const characterUrl = page.url();
  const renamed = await renameCharacterTitle(page, name);
  const shownName = await readCharacterName(page);
  return {
    status: 'success',
    ...staged,
    renamed,
    name_shown: shownName,
    character_url: characterUrl,
    character_id: characterUrl.split('/character/')[1]?.split(/[/?#]/)[0] || null,
    credits_consumed: false,
    screenshot: await takeScreenshot(page, 'character-created'),
    message: renamed
      ? `Character "${name}" created. Flow keeps rendering its image in the background.`
      : `Character created, but it could not be renamed to "${name}"; Flow shows "${shownName}".`,
  };
}

/**
 * Open the project's characters through the sidebar and read their names.
 * Throws when Flow lands anywhere but the characters filter or the new
 * character form (a 404, or a page that did not change).
 *
 * @returns {Promise<{view: string, url: string, characters: string[]}>}
 */
export async function listProjectCharacters(page) {
  projectRoot(page);
  await openProjectGrid(page);

  const icons = iconNames('characters').map(escapeRegex).join('|');
  const entry = page.locator(`${NAV_LIST} button`).filter({ hasText: new RegExp(`^\\s*(?:${icons})`) }).first();
  await entry.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  if (!(await entry.isVisible().catch(() => false))) {
    const screenshot = await takeScreenshot(page, 'characters-entry-not-found');
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'The project sidebar has no Characters entry.', { screenshot });
  }

  await entry.click();
  // Short timeout: once Flow opens the form, the sidebar entry is gone.
  const isActive = async () => /mdc-list-item--activated/.test(
    (await entry.getAttribute('class', { timeout: 1000 }).catch(() => '')) || '');
  const onForm = async () => /\/character\/?$/.test(new URL(page.url()).pathname)
    && page.locator(FORM_EDITOR).first().isVisible().catch(() => false);

  const deadline = Date.now() + 10000;
  let state = { url: page.url(), filterActive: false, onCreateForm: false };
  while (Date.now() < deadline) {
    await page.waitForTimeout(500);
    const onCreateForm = !!(await onForm());
    state = { url: page.url(), onCreateForm, filterActive: onCreateForm ? false : await isActive() };
    if (state.onCreateForm || state.filterActive) break;
  }

  const view = classifyCharactersView(state);
  if (view === 'not_found' || view === 'unknown') {
    const screenshot = await takeScreenshot(page, 'characters-view-unknown');
    throw new FlowError(view === 'not_found' ? ErrorCodes.FLOW_PAGE_NOT_FOUND : ErrorCodes.UNKNOWN_UI_CHANGE,
      `Flow did not show the characters (at ${page.url()}).`, { screenshot });
  }

  let characters = [];
  if (view === 'characters_filter') {
    await page.waitForTimeout(1500);
    characters = (await page.locator('flow-character-tile .character-tile-name').allTextContents())
      .map((t) => t.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
  }
  return { view, url: page.url(), characters };
}
