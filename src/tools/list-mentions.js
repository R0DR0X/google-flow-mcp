import { logger } from '../utils/logger.js';
import { getPage } from '../browser/connect.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { PROMPT_EDITOR_SELECTOR } from '../browser/selectors.js';
import { ensureProjectInContext } from '../navigation/project-navigator.js';
import { listMentionOptions } from '../navigation/mentions.js';
import { openProjectGrid } from '../video/flow-video-ui.js';

/**
 * List what Flow's "@" picker offers in the project's main prompt: images,
 * characters, uploads and so on, each as { name, type, type_label }. The
 * prompt's text is left as it was.
 */
export async function handleListMentionOptions(args = {}) {
  const page = getPage();

  await ensureProjectInContext(page, {
    name: args.project_name,
    campaign: args.campaign,
  });
  // The project grid's prompt, never a character or scene editor's.
  await openProjectGrid(page);

  const editor = page.locator(PROMPT_EDITOR_SELECTOR).first();
  if (!(await editor.isVisible().catch(() => false))) {
    const screenshot = await takeScreenshot(page, 'list-mentions-no-editor');
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'Could not find the project\'s prompt editor.', { screenshot });
  }

  const references = await listMentionOptions(page, editor);
  if (references === null) {
    const screenshot = await takeScreenshot(page, 'list-mentions-no-picker');
    throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'Typing "@" did not open Flow\'s reference picker.', { screenshot });
  }
  logger.info('Listed @ mention options', { count: references.length });

  return {
    status: 'success',
    references,
    names: references.map((r) => r.name),
    message: references.length > 0
      ? `Found ${references.length} reference(s) available via @name.`
      : 'The @ picker opened but the project has no images or characters yet.',
    screenshot: await takeScreenshot(page, 'mention-options'),
  };
}
