import fs from 'fs';
import { logger } from '../utils/logger.js';
import { getPage } from '../browser/connect.js';
import { jobQueue } from '../queue/job-queue.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { saveMetadata } from '../utils/file-manager.js';
import { ensureProjectInContext } from '../navigation/project-navigator.js';
import { insertMentionReferences } from '../navigation/mentions.js';
import { get } from '../utils/config.js';
import { handleDownloadLatest } from './download-latest.js';
import {
  resolveVideoModel,
  normalizeVideoRatio,
  normalizeDuration,
  normalizeQuantity,
  normalizeReferenceImages,
  sanitizePromptText,
} from '../video/video-params.js';
import {
  checkStagedSettings,
  matchModelOption,
  pickNewVideos,
  newTextLines,
  detectLimitMessage,
  detectGenerationFailure,
  buildCompletedResult,
} from '../video/video-state.js';
import {
  promptEditor,
  generateButton,
  readSettingsChip,
  countIngredientChips,
  openProjectGrid,
  clearPrompt,
  fillPrompt,
  configureVideoSettings,
  acceptBlockingDialogs,
  countConfirmButtons,
  clickNewConfirmButton,
  attachReferenceImages,
  scrollGridToTop,
  readVideoTiles,
  resolveVideoUrl,
  readStatusText,
} from '../video/flow-video-ui.js';

const CREDIT_NOTE = 'Video generation in Flow draws down the monthly credit pool.';

// Flow video takes roughly 60-180 s; never wait less than five minutes.
const MIN_VIDEO_WAIT_MS = 300000;

export async function handleGenerateVideo(args) {
  const autoConfirm = args.auto_confirm === true;
  const job = jobQueue.createJob('video_generation', {
    prompt: args.prompt,
    model: args.model || 'auto',
    ratio: args.ratio,
    duration: args.duration,
    quantity: args.quantity || 1,
    auto_confirm: autoConfirm,
    referenceImages: args.reference_images,
    useCharacter: args.use_character,
    useScene: args.use_scene,
    ingredients: args.ingredients,
    project_name: args.project_name,
    campaign: args.campaign,
  });

  try {
    jobQueue.startJob(job.id);

    // Validate everything before touching the browser: a bad duration or a
    // missing file must fail before anything is staged, let alone paid for.
    const model = resolveVideoModel(args.model, get('videoModels', {}));
    const ratio = normalizeVideoRatio(args.ratio, get('videoRatios', ['9:16', '16:9']));
    const duration = normalizeDuration(args.duration, get('durations', ['4s', '6s', '8s', '10s']));
    const quantity = normalizeQuantity(args.quantity);
    const referenceImages = normalizeReferenceImages(args.reference_images, (p) => fs.existsSync(p));
    const prompt = sanitizePromptText(args.prompt);
    if (!prompt) {
      throw new FlowError(ErrorCodes.INVALID_PARAMS, 'A non-empty prompt is required.');
    }
    logger.info('Video request', { model, ratio, duration, quantity, references: referenceImages.length, autoConfirm });

    const page = getPage();
    await ensureProjectInContext(page, {
      name: args.project_name,
      campaign: args.campaign,
    });
    await openProjectGrid(page);

    if (!(await promptEditor(page).isVisible().catch(() => false))) {
      await takeScreenshot(page, 'no-prompt-input-video');
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, 'Could not find Flow\'s prompt editor for video.');
    }

    // Start from an empty prompt: leftover text or ingredient chips from an
    // earlier call would otherwise ride along into a paid generation.
    await clearPrompt(page);

    const { modelShown, creditEstimate } = await configureVideoSettings(page, {
      model,
      ratio,
      duration,
      quantity,
      useIngredients: referenceImages.length > 0,
    });

    // References first: the upload dialogs steal focus, and the editor is
    // refocused once they are done.
    const references = referenceImages.length > 0
      ? await attachReferenceImages(page, referenceImages)
      : { attached: [], dialogs: [] };

    await fillPrompt(page, prompt);

    // "@" references to existing project images/characters/scenes.
    const mentionNames = [
      ...(Array.isArray(args.ingredients) ? args.ingredients : []),
      ...(args.use_character ? [args.use_character] : []),
      ...(args.use_scene ? [args.use_scene] : []),
    ];
    let mentionResults = { inserted: [], failed: [] };
    if (mentionNames.length > 0) {
      mentionResults = await insertMentionReferences(page, promptEditor(page), mentionNames);
      if (mentionResults.failed.length > 0) {
        logger.warn('Some @ mention references could not be inserted', { failed: mentionResults.failed });
      }
    }

    references.dialogs.push(...(await acceptBlockingDialogs(page)));

    // The chip is Flow's own summary of what will be generated. If it
    // disagrees with the request (e.g. a Veo model fixed at 8 s), stop here.
    const chip = await readSettingsChip(page);
    const problems = checkStagedSettings({ ratio, duration, quantity }, chip);
    if (problems.length > 0) {
      await takeScreenshot(page, 'video-settings-mismatch');
      throw new FlowError(ErrorCodes.INVALID_PARAMS,
        `Flow is not staged as requested: ${problems.join('; ')}.`, { problems, chip: chip.text });
    }
    const ingredientChips = await countIngredientChips(page);

    const staged = {
      model_used: model,
      model_shown: modelShown,
      ratio,
      duration,
      quantity,
      prompt,
      settings_chip: chip.text,
      credits_estimate: creditEstimate,
      reference_images_attached: references.attached,
      ingredient_chips: ingredientChips,
      dialogs_accepted: references.dialogs,
      ingredients_inserted: mentionResults.inserted,
      ingredients_failed: mentionResults.failed,
      account: get('expectedAccount'),
      jobId: job.id,
    };

    if (!autoConfirm) {
      const screenshot = await takeScreenshot(page, 'video-ready-for-confirmation');
      const result = {
        status: 'ready_for_confirmation',
        type: 'video',
        ...staged,
        credits_consumed: false,
        credits_note: CREDIT_NOTE,
        screenshot,
        message: 'Video is staged in Flow; nothing was generated. ' +
          `Call again with auto_confirm=true to generate${creditEstimate ? ` (Flow estimates ${creditEstimate} credits)` : ''}.`,
      };
      saveMetadata(job.id, { type: 'video', ...result });
      jobQueue.completeJob(job.id, result);
      return result;
    }

    // ─── Paid path ──────────────────────────────────────────────────────────
    logger.info('auto_confirm=true — running safety checks before clicking Generate');
    if (chip.mode !== 'video') {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE, `Refusing to generate: Flow is in "${chip.mode}" mode, not video.`);
    }
    if (!matchModelOption(model, [modelShown])) {
      throw new FlowError(ErrorCodes.MODEL_NOT_AVAILABLE,
        `Refusing to generate: Flow shows model "${modelShown}", requested "${model}".`);
    }
    if (referenceImages.length > 0 && ingredientChips < referenceImages.length) {
      throw new FlowError(ErrorCodes.UNKNOWN_UI_CHANGE,
        `Refusing to generate: ${referenceImages.length} reference image(s) requested, ${ingredientChips} attached.`);
    }
    const preGenerateScreenshot = await takeScreenshot(page, 'video-pre-generate-verification');

    const generateBtn = generateButton(page);
    if (!(await generateBtn.isVisible().catch(() => false))) {
      throw new FlowError(ErrorCodes.GENERATION_BUTTON_DISABLED, 'Generate button not found');
    }
    if (await generateBtn.isDisabled().catch(() => false)) {
      throw new FlowError(ErrorCodes.GENERATION_BUTTON_DISABLED, 'Generate button is disabled');
    }

    // Baselines, so nothing that was already on the page passes for new.
    await scrollGridToTop(page);
    const beforeKeys = new Set((await readVideoTiles(page)).map((t) => t.key).filter(Boolean));
    const statusBefore = await readStatusText(page);
    const confirmBaseline = await countConfirmButtons(page);

    logger.info('Clicking Generate — video credits will be consumed', { model, duration, creditEstimate });
    await generateBtn.click();
    // The paid wait starts now; restart the job clock so the queue does not
    // reap the job for time spent staging.
    jobQueue.startJob(job.id);

    // Flow may ask first: (A) the agent posts an "Accept?" control, or (B) a
    // credit dialog appears. Most often (C) it just starts.
    let flowMode = 'direct';
    const confirmDeadline = Date.now() + Math.max(get('agentResponseTimeoutMs', 5000), 8000);
    while (Date.now() < confirmDeadline) {
      const accepted = await acceptBlockingDialogs(page, { allowSpend: true });
      if (accepted.length > 0) { flowMode = 'dialog'; break; }
      const clicked = await clickNewConfirmButton(page, confirmBaseline);
      if (clicked) { flowMode = 'agent'; break; }
      await page.waitForTimeout(500);
    }
    logger.info('Generation flow', { mode: flowMode });

    const pollMs = get('generationPollIntervalMs', 5000);
    const waitMs = Math.max(MIN_VIDEO_WAIT_MS, get('jobTimeoutMs', MIN_VIDEO_WAIT_MS));
    const started = Date.now();
    let fresh = [];
    let lastShot = started;
    while (Date.now() - started < waitMs) {
      await page.waitForTimeout(pollMs);
      await acceptBlockingDialogs(page, { allowSpend: true });

      const lines = newTextLines(statusBefore, await readStatusText(page))
        .filter((l) => !prompt.includes(l));
      const limit = detectLimitMessage(lines);
      if (limit) {
        await takeScreenshot(page, 'video-limit-reached');
        throw new FlowError(ErrorCodes.GOOGLE_LIMIT_REACHED, `Flow refused the video: ${limit}`, { message: limit });
      }
      const failure = detectGenerationFailure(lines);
      if (failure) {
        await takeScreenshot(page, 'video-generation-failed');
        throw new FlowError(ErrorCodes.GENERATION_FAILED, `Flow could not generate the video: ${failure}`, { message: failure });
      }

      fresh = pickNewVideos(beforeKeys, await readVideoTiles(page), quantity);
      if (fresh.length >= quantity) break;

      if (Date.now() - lastShot >= 60000) {
        lastShot = Date.now();
        logger.info('Still waiting for the video', { elapsedMs: lastShot - started });
        await takeScreenshot(page, `video-wait-${Math.round((lastShot - started) / 1000)}s`);
      }
    }

    if (fresh.length === 0) {
      await takeScreenshot(page, 'video-not-detected');
      throw new FlowError(ErrorCodes.GENERATION_TIMEOUT,
        `No new video appeared within ${Math.round(waitMs / 1000)} s. It may still finish in the Flow project: ${page.url()}`,
        { waitMs, projectUrl: page.url() });
    }

    const videoUrls = [];
    for (const tile of fresh) {
      const url = await resolveVideoUrl(page, tile.key);
      if (url) videoUrls.push(url);
    }

    // Save in the same call. A failed save is reported, never allowed to
    // throw away a generation that was already paid for.
    let files = [];
    let downloadError = null;
    if (videoUrls.length === 0) {
      downloadError = 'The new video tile appeared but its video URL could not be read.';
    } else {
      try {
        const download = await handleDownloadLatest({ urls: videoUrls });
        files = download.files || [];
      } catch (err) {
        downloadError = err.message;
        logger.warn('Video generated but the download failed', { error: err.message });
      }
    }

    const result = buildCompletedResult({
      jobId: job.id,
      model,
      ratio,
      duration,
      quantity,
      prompt,
      videoUrls,
      files,
      downloadError,
      projectUrl: page.url(),
      ...staged,
      videos_detected: fresh.length,
      flow_mode: flowMode,
      credits_note: CREDIT_NOTE,
      pre_generate_screenshot: preGenerateScreenshot,
      screenshot: await takeScreenshot(page, 'video-completed'),
    });
    saveMetadata(job.id, { type: 'video', ...result });
    jobQueue.completeJob(job.id, result);
    return result;
  } catch (err) {
    try { await takeScreenshot(getPage(), 'generate-video-error'); } catch { /* not connected */ }
    jobQueue.failJob(job.id, err);
    throw err;
  }
}
