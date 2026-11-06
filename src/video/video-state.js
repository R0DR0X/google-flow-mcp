/**
 * Pure interpretation of what Flow's prompt box shows, in Video and Image mode.
 *
 * The browser side (flow-video-ui.js) only reads text and URLs off the page;
 * deciding what they mean happens here, where it can be unit-tested without a
 * browser or credits.
 */

const RATIO_BY_ICON = {
  crop_16_9: '16:9',
  crop_9_16: '9:16',
  crop_square: '1:1',
  crop_landscape: '4:3',
  crop_portrait: '3:4',
};

export const RATIO_ICONS = Object.fromEntries(
  Object.entries(RATIO_BY_ICON).map(([icon, ratio]) => [ratio, icon])
);

// The mode word is localised; these are the variants of the two Flow modes.
const VIDEO_MODE_WORDS = /^(video|vídeo|vidéo)$/i;
const IMAGE_MODE_WORDS = /^(image|imagen|imagem|images|imágenes)$/i;
// In Image mode the chip names the model instead of the mode.
const IMAGE_MODEL_NAMES = /\b(nano banana|imagen \d)/i;

/**
 * Parse the settings chip in the prompt box, e.g.
 * "Video · 720p · 8 s crop_16_9 x1" or, in Image mode,
 * "🍌 Nano Banana Pro crop_9_16 x1". Veo models show no resolution.
 */
export function parseSettingsChip(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const first = clean.split('·')[0].trim();
  const mode = VIDEO_MODE_WORDS.test(first) ? 'video'
    : IMAGE_MODE_WORDS.test(first) || IMAGE_MODEL_NAMES.test(first) ? 'image'
      : null;

  const resolution = (clean.match(/\b(\d{3,4}p)\b/) || [])[1] || null;
  const durationMatch = clean.match(/\b(\d+)\s*s\b/);
  const iconMatch = clean.match(/\b(crop_[a-z0-9_]+?)(?=\s|$)/);
  const quantityMatch = clean.match(/\bx([1-4])\b/);

  return {
    mode,
    resolution,
    duration: durationMatch ? `${Number(durationMatch[1])}s` : null,
    ratio: iconMatch ? RATIO_BY_ICON[iconMatch[1]] || null : null,
    quantity: quantityMatch ? Number(quantityMatch[1]) : null,
  };
}

/**
 * Compare what was requested with what the chip says is staged.
 * `expected.mode` defaults to "video".
 * @returns {string[]} one human-readable line per mismatch
 */
export function checkStagedSettings(expected, chip) {
  const problems = [];
  const mode = expected.mode || 'video';
  if (chip.mode !== mode) problems.push(`mode is "${chip.mode}", expected "${mode}"`);
  for (const field of ['ratio', 'duration', 'quantity']) {
    if (expected[field] !== undefined && chip[field] !== expected[field]) {
      problems.push(`${field} requested ${expected[field]} but Flow shows ${chip[field]}`);
    }
  }
  return problems;
}

/**
 * Menu items render as "<icon><model name>": an icon ligature for video
 * ("volume_upVeo 3.1 - Lite"), an emoji for image ("🍌 Nano Banana Pro").
 */
export function stripLeadingIcon(text) {
  return String(text || '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/^[a-z0-9_]+(?=[A-Z])/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Every model menu option that can serve a requested model, in menu order.
 * "Omni Flash" is a family listed by version ("Omni 1.2 Flash", "Omni 1.1
 * Flash"); the versions differ in which durations they offer and in cost, so
 * the caller tries them in order. Any other name is one exact option or,
 * when Flow lists only a newer point version of it ("Nano Banana 2" shown as
 * "Nano Banana 2.1"), that version.
 * @returns {string[]} raw option texts, so the caller can click them
 */
export function modelCandidates(model, optionTexts) {
  const target = String(model || '').toLowerCase();
  const exact = optionTexts.filter((t) => stripLeadingIcon(t).toLowerCase() === target);
  if (exact.length > 0) return exact.slice(0, 1);
  if (target === 'omni flash') {
    return optionTexts.filter((t) => /^omni\b.*\bflash$/i.test(stripLeadingIcon(t)));
  }
  if (!/\d$/.test(target)) return [];
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const version = new RegExp(`^${escaped}(\\.\\d+)+$`, 'i');
  return optionTexts.filter((t) => version.test(stripLeadingIcon(t))).slice(0, 1);
}

/** The first candidate (the newest listed version for a family name), or null. */
export function matchModelOption(model, optionTexts) {
  return modelCandidates(model, optionTexts)[0] || null;
}

/** The model name shown on the settings panel's model button. */
export function modelNameFromButton(text) {
  return String(text || '').replace(/arrow_drop_down/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Stable identity of a Flow media URL. The same asset is served as
 * ".../asb/<token>" (thumbnail), ".../asb/<token>=mm,22,15" (video) and
 * ".../asb/<token>=s1600-rw" (sized image), so the suffix is dropped.
 */
export function mediaKey(url) {
  if (!url) return null;
  const noQuery = String(url).split('?')[0];
  const slash = noQuery.lastIndexOf('/');
  const tail = noQuery.slice(slash + 1).split('=')[0];
  return noQuery.slice(0, slash + 1) + tail;
}

/**
 * The newest media tiles (video or image) that were not on the page before
 * Generate was clicked, in page order (Flow lists the most recent first).
 * Tiles still rendering have no key yet and are skipped.
 */
export function pickNewMedia(beforeKeys, tiles, quantity) {
  return tiles
    .filter((t) => t.key && !beforeKeys.has(t.key))
    .slice(0, quantity);
}

export const pickNewVideos = pickNewMedia;

/** Lines present in `after` but not in `before`, trimmed, blanks dropped. */
export function newTextLines(before, after) {
  const seen = new Set(String(before || '').split('\n').map((l) => l.trim()));
  return String(after || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !seen.has(l));
}

const LIMIT_PATTERNS = [
  /\blimit\b/i,
  /\bl[íi]mite\b/i,
  /\bquota\b/i,
  /\bcuota\b/i,
  /not enough credits/i,
  /insufficient credits/i,
  /out of credits/i,
  /no tienes suficientes cr[ée]ditos/i,
  /cr[ée]ditos insuficientes/i,
  /sin cr[ée]ditos/i,
];

/** @returns {string|null} the first line that reads as a quota/limit message */
export function detectLimitMessage(lines) {
  return lines.find((l) => LIMIT_PATTERNS.some((re) => re.test(l))) || null;
}

const FAILURE_PATTERNS = [
  /no se pudo generar/i,
  /couldn['’]t generate/i,
  /could not generate/i,
  /failed to generate/i,
  /generation failed/i,
  /error al generar/i,
  /fall[óo] la generaci[óo]n/i,
];

/** @returns {string|null} the first line that reads as a failed generation */
export function detectGenerationFailure(lines) {
  return lines.find((l) => FAILURE_PATTERNS.some((re) => re.test(l))) || null;
}

/** "La generación usará 12 créditos" / "will use 12 credits" → 12 */
export function parseCreditEstimate(text) {
  const match = String(text || '').match(/(\d+)\s*(?:cr[ée]ditos?|credits?)\b/i);
  return match ? Number(match[1]) : null;
}

// Time kept back from the queue's job timeout for reading the video URLs and
// saving the files after the wait; without it the queue reaps a paid job
// mid-poll.
export const VIDEO_WAIT_MARGIN_MS = 90000;

/** How long to wait for a paid video, given the queue's job timeout. */
export function videoWaitMs(jobTimeoutMs) {
  return Math.max(0, jobTimeoutMs - VIDEO_WAIT_MARGIN_MS);
}

export function buildCompletedResult({
  jobId, model, ratio, duration, quantity, prompt, videoUrls, files, downloadError,
  projectUrl, ...extra
}) {
  const saved = files.length > 0
    ? `Saved to disk: ${files.join(', ')}. `
    : `They were NOT saved to disk${downloadError ? ` (${downloadError})` : ''}. `;
  return {
    status: 'completed',
    type: 'video',
    model_used: model,
    ratio,
    duration,
    quantity,
    prompt,
    video_urls: videoUrls,
    files,
    download_error: downloadError,
    credits_consumed: true,
    project_url: projectUrl,
    jobId,
    ...extra,
    message: `${videoUrls.length} video(s) generated. ${saved}View them in the project: ${projectUrl}`,
  };
}
