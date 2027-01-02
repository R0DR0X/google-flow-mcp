import fs from 'fs';
import { logger } from '../utils/logger.js';
import { getPage } from '../browser/connect.js';
import { jobQueue } from '../queue/job-queue.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { assertImageFiles } from '../utils/image-file.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { saveMetadata } from '../utils/file-manager.js';
import { ensureProjectInContext } from '../navigation/project-navigator.js';
import { insertMentionReferences } from '../navigation/mentions.js';
import { get } from '../utils/config.js';
import { handleDownloadLatest } from './download-latest.js';
import { resolveImageModel, normalizeImageRatio, describeGeneratedImages } from '../image/image-params.js';
import { assertImageGenerateSafe } from '../image/image-safety.js';
import { normalizeQuantity, normalizeReferenceImages, sanitizePromptText } from '../video/video-params.js';
import {
  checkStagedSettings,
  mediaKey,
  pickNewMedia,
  newTextLines,
  detectLimitMessage,
  detectGenerationFailure,
} from '../video/video-state.js';
import {
  promptEditor,
  generateButton,
  readSettingsChip,
  openProjectGrid,
  clearPrompt,
  fillPrompt,
  configureImageSettings,
  attachReferenceImages,
  countIngredientChips,
  readCreditEstimate,
  acceptBlockingDialogs,
  countConfirmButtons,
  clickNewConfirmButton,
  scrollGridToTop,
  readImageTiles,
  readStatusText,
} from '../video/flow-video-ui.js';

// Flow bills video against the monthly credit pool. Images do not draw it
// down, so reporting them as credit-consuming was simply false — and the same
// field is read for video, where it has to stay true to mean anything.
const IMAGE_CREDIT_NOTE =
  'Image generation in Flow does not draw down the monthly credit pool. Only video does.';

// Nano Banana Pro takes up to a minute; never wait less than three.
const MIN_IMAGE_WAIT_MS = 180000;

export async function handleGenerateImage(args) {
  const autoConfirm = args.auto_confirm === true;
  const job = jobQueue.createJob('image_generation', {
    prompt: args.prompt,
    model: args.model || 'auto',
    ratio: args.ratio || '16:9',
    auto_confirm: autoConfirm,
    download: args.download !== false,
    quantity: args.quantity || 1,
    outputFolder: args.output_folder,
    useCharacter: args.use_character,
    useScene: args.use_scene,
    useTool: args.use_tool,
    referenceImages: args.reference_images,
    project_name: args.project_name,
    campaign: args.campaign,
  });

  try {
    jobQueue.startJob(job.id);

    // Validate before touching the browser.
    const imageModels = get('imageModels', {});
    const model = resolveImageModel(args.model, imageModels);
    // 🛡️ SAFETY: an image request must never resolve to a video model.
    if (get('videoModels', {})[model]) {
      throw new FlowError(ErrorCodes.MODEL_NOT_AVAILABLE,
        `🚨 SAFETY BLOCK: "${model}" is a VIDEO model. ` +
        `Refusing to generate to avoid consuming video credits. Image models: ${Object.keys(imageModels).join(', ')}`);
    }
    const ratio = normalizeImageRatio(args.ratio, get('ratios', []));
    const quantity = normalizeQuantity(args.quantity);
    const referenceImages = assertImageFiles(normalizeReferenceImages(args.reference_images, (p) => fs.existsSync(p)));
    const prompt = sanitizePromptText(args.prompt);
    if (!prompt) {
      throw new FlowError(ErrorCodes.INVALID_PARAMS, 'A non-empty prompt is required.');
    }
    logger.info('Image request', { model, ratio, quantity, autoConfirm, references: referenceImages.length });

    const page = getPage();
    await ensureProjectInContext(page, {
      name: args.project_name,
      campaign: args.campaign,
    });
    await openProjectGrid(page);

    if (!(await promptEditor(page).isVisible().catch(() => false))) {
      await takeScreenshot(page, 'no-prompt-input');
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
        'Could not find Flow\'s prompt editor inside the project. The Flow UI may have changed.');
    }

    await clearPrompt(page);
    const { modelShown, creditEstimate: settingsEstimate } = await configureImageSettings(page, { model, ratio, quantity });

    // References after Image mode is set, before the text: the upload dialogs
    // steal focus, and the editor is refocused once they are done. The cost is
    // read again with them attached, so the 0-credit check sees what Generate
    // would really run.
    let references = { attached: [], reused: [], dialogs: [] };
    let creditEstimate = settingsEstimate;
    if (referenceImages.length > 0) {
      references = await attachReferenceImages(page, referenceImages);
      creditEstimate = await readCreditEstimate(page);
    }
    await fillPrompt(page, prompt);
    logger.info('Prompt filled', { promptLength: prompt.length });

    // Insert "@" references for any existing images/characters to use as ingredients.
    // Flow opens a popup when "@" is typed, listing project images and characters.
    const mentionNames = Array.isArray(args.ingredients) ? args.ingredients : [];
    let mentionResults = { inserted: [], failed: [] };
    if (mentionNames.length > 0) {
      mentionResults = await insertMentionReferences(page, promptEditor(page), mentionNames);
      if (mentionResults.failed.length > 0) {
        logger.warn('Some @ mention references could not be inserted', {
          failed: mentionResults.failed,
        });
      }
      await page.waitForTimeout(300);
    }
    await acceptBlockingDialogs(page);

    // The chip is Flow's own summary of what Generate will make.
    const chip = await readSettingsChip(page);
    const problems = checkStagedSettings({ mode: 'image', ratio, quantity }, chip);
    const ingredientChips = await countIngredientChips(page);
    if (ingredientChips < referenceImages.length) {
      problems.push(`${referenceImages.length} reference image(s) requested but ${ingredientChips} ingredient chip(s) attached`);
    }
    if (problems.length > 0) {
      await takeScreenshot(page, 'image-settings-mismatch');
      throw new FlowError(ErrorCodes.INVALID_PARAMS,
        `Flow is not staged as requested: ${problems.join('; ')}.`, { problems, chip: chip.text });
    }

    // ⚠️ DECISION POINT — auto_confirm determines if we click Generate
    if (!autoConfirm) {
      // SAFE MODE: Setup only, no click. Return "ready_for_confirmation".
      const setupScreenshot = await takeScreenshot(page, 'image-ready-for-confirmation');
      const result = {
        status: 'ready_for_confirmation',
        type: 'image',
        message: '✅ Prompt, model and ratio are ready. Nothing was generated yet. ' +
          `To actually generate, call again with auto_confirm=true. ${IMAGE_CREDIT_NOTE}`,
        credits_consumed: false,
        credits_note: IMAGE_CREDIT_NOTE,
        credits_estimate: creditEstimate,
        model_used: model,
        model_shown: modelShown,
        ratio,
        prompt,
        settings_chip: chip.text,
        reference_images_attached: references.attached,
        reference_images_reused: references.reused,
        ingredient_chips: ingredientChips,
        ingredients_inserted: mentionResults.inserted,
        ingredients_failed: mentionResults.failed,
        account: get('expectedAccount'),
        screenshot: setupScreenshot,
        jobId: job.id,
      };
      jobQueue.completeJob(job.id, result);
      return result;
    }

    // 🛡️ SAFETY: verify Image mode, cost and model from the UI itself before
    // clicking Generate.
    logger.info('⚠️ auto_confirm=true — running safety checks before clicking Generate');
    assertImageGenerateSafe({ chip, creditEstimate, model, modelShown });
    await takeScreenshot(page, 'pre-generate-verification');

    const generateBtnLocator = generateButton(page);
    if (!(await generateBtnLocator.isVisible().catch(() => false))) {
      await takeScreenshot(page, 'no-generate-btn');
      throw new FlowError(ErrorCodes.GENERATION_BUTTON_DISABLED, 'Generate button not found');
    }
    if (await generateBtnLocator.isDisabled().catch(() => false)) {
      await takeScreenshot(page, 'generate-disabled');
      throw new FlowError(ErrorCodes.GENERATION_BUTTON_DISABLED, 'Generate button is disabled');
    }

    // Baselines, so no image that was already on the page passes for new.
    await scrollGridToTop(page);
    const beforeKeys = new Set((await readImageTiles(page)).map((t) => mediaKey(t.src)).filter(Boolean));
    const statusBefore = await readStatusText(page);
    const confirmBaseline = await countConfirmButtons(page, { allowSpend: false });

    logger.info('Clicking Generate in Image mode', { model, ratio, quantity });
    await generateBtnLocator.click();
    jobQueue.startJob(job.id);

    // Flow may ask first (the agent's "Accept?" control or a consent dialog);
    // most often it just starts. Images are free: a button or dialog that
    // would spend credits is never accepted here.
    let flowMode = 'direct';
    const confirmDeadline = Date.now() + get('agentResponseTimeoutMs', 5000);
    while (Date.now() < confirmDeadline) {
      if ((await acceptBlockingDialogs(page)).length > 0) { flowMode = 'dialog'; break; }
      if (await clickNewConfirmButton(page, confirmBaseline, { allowSpend: false })) { flowMode = 'agent'; break; }
      await page.waitForTimeout(500);
    }
    logger.info('Generation flow', { mode: flowMode });

    // Wait for the NEW images only.
    const waitMs = Math.max(MIN_IMAGE_WAIT_MS, get('generationTimeoutMs', 120000));
    const started = Date.now();
    let fresh = [];
    while (Date.now() - started < waitMs) {
      await page.waitForTimeout(2000);

      const lines = newTextLines(statusBefore, await readStatusText(page))
        .filter((l) => !prompt.includes(l));
      const limit = detectLimitMessage(lines);
      if (limit) {
        await takeScreenshot(page, 'image-limit-reached');
        throw new FlowError(ErrorCodes.GOOGLE_LIMIT_REACHED, `Flow refused the image: ${limit}`, { message: limit });
      }
      const failure = detectGenerationFailure(lines);
      if (failure) {
        await takeScreenshot(page, 'image-generation-failed');
        throw new FlowError(ErrorCodes.GENERATION_FAILED, `Flow could not generate the image: ${failure}`, { message: failure });
      }

      fresh = pickNewMedia(beforeKeys, await readImageTiles(page), quantity);
      if (fresh.length >= quantity) break;
    }

    if (fresh.length === 0) {
      await takeScreenshot(page, 'no-images-detected');
      throw new FlowError(ErrorCodes.GENERATION_TIMEOUT,
        `No new image appeared within ${Math.round(waitMs / 1000)} s. ` +
        `It may still finish in the Flow project: ${page.url()}`);
    }
    logger.info('Generated images detected', { count: fresh.length });

    // The tiles show 512 px thumbnails; report the uuids and full-size URLs.
    const { uuids: generatedImageUuids, urls: imageUrls } = describeGeneratedImages(fresh);
    const projectUrl = page.url();

    // STEP 14: Save to disk in the same call.
    // Leaving this as a separate flow_download_latest call meant the model had
    // to remember a second step, and when it forgot, the images existed only
    // inside the Flow project — from the caller's side, nothing arrived.
    const wantsDownload = args.download !== false;
    let files = [];
    let downloadError = null;
    if (wantsDownload) {
      try {
        const download = await handleDownloadLatest({ urls: imageUrls });
        files = download.files || [];
        logger.info('Generated images saved to disk', { count: files.length });
      } catch (err) {
        // The images exist and their URLs are in the result; a failed save is
        // reported, never allowed to throw away a successful generation.
        downloadError = err.message;
        logger.warn('Generation succeeded but the download failed', { error: err.message });
      }
    }

    saveMetadata(job.id, {
      type: 'image',
      model,
      ratio,
      auto_confirm: true,
      quantity: args.quantity || 1,
      prompt: args.prompt,
      reference_images: references.attached,
      ingredients_requested: mentionNames,
      ingredients_inserted: mentionResults.inserted,
      ingredients_failed: mentionResults.failed,
      jobId: job.id,
      imageUuids: generatedImageUuids,
      projectUrl,
      files,
    });

    jobQueue.completeJob(job.id, {
      status: 'success',
      type: 'image',
      account: get('expectedAccount'),
      model_used: model,
      ratio,
      prompt: args.prompt,
      reference_images_attached: references.attached,
      reference_images_reused: references.reused,
      ingredients_inserted: mentionResults.inserted,
      ingredients_failed: mentionResults.failed,
      image_count: generatedImageUuids.length,
      image_uuids: generatedImageUuids,
      image_urls: imageUrls,
      project_url: projectUrl,
      credits_consumed: false,
      credits_note: IMAGE_CREDIT_NOTE,
      files,
      download_error: downloadError,
      message:
        `${generatedImageUuids.length} image(s) generated. ` +
        (files.length > 0
          ? `Saved to disk: ${files.join(', ')}. `
          : wantsDownload
            ? `They were NOT saved to disk${downloadError ? ` (${downloadError})` : ''}. `
            : 'Not downloaded (download=false). ') +
        `View them in the project: ${projectUrl}`,
    });

    return jobQueue.getJob(job.id).result;
  } catch (err) {
    try { await takeScreenshot(getPage(), 'generate-image-error'); } catch { /* not connected */ }
    jobQueue.failJob(job.id, err);
    throw err;
  }
}
