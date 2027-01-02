import fs from 'fs';
import { getPage } from '../browser/connect.js';
import { jobQueue } from '../queue/job-queue.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { assertImageFiles } from '../utils/image-file.js';
import { saveMetadata } from '../utils/file-manager.js';
import { ensureProjectInContext } from '../navigation/project-navigator.js';
import { normalizeReferenceImages, sanitizePromptText } from '../video/video-params.js';
import { createCharacter } from '../characters/character-ui.js';

/**
 * flow_create_character: fill Flow's new character form (/project/<id>/character)
 * and, with auto_confirm (default true), submit it when Flow shows no credit
 * cost, then name the character. See characters/character-ui.js.
 */
export async function handleCreateCharacter(args = {}) {
  const job = jobQueue.createJob('create_character', {
    name: args.name,
    description: args.description,
    reference_images: args.reference_images,
    auto_confirm: args.auto_confirm,
    project_name: args.project_name,
    campaign: args.campaign,
  });

  try {
    jobQueue.startJob(job.id);

    // Everything is checked before the browser is touched.
    const name = typeof args.name === 'string' ? args.name.replace(/\s+/g, ' ').trim() : '';
    if (!name) throw new FlowError(ErrorCodes.INVALID_PARAMS, 'A non-empty character name is required.');
    // A typed line break is an Enter keypress, and Enter submits the form.
    const description = sanitizePromptText(args.description);
    if (!description) throw new FlowError(ErrorCodes.INVALID_PARAMS, 'A non-empty character description is required.');
    const referenceImages = assertImageFiles(normalizeReferenceImages(args.reference_images, (p) => fs.existsSync(p)));

    const page = getPage();
    await ensureProjectInContext(page, {
      name: args.project_name,
      campaign: args.campaign,
    });

    const result = {
      ...(await createCharacter(page, {
        name,
        description,
        referenceImages,
        autoConfirm: args.auto_confirm !== false,
      })),
      jobId: job.id,
    };

    saveMetadata(job.id, { ...result, projectName: args.project_name, campaign: args.campaign });
    jobQueue.completeJob(job.id, result);
    return result;
  } catch (err) {
    try { await takeScreenshot(getPage(), 'create-character-error'); } catch { /* not connected */ }
    jobQueue.failJob(job.id, err);
    throw err;
  }
}
