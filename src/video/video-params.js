import path from 'path';
import { FlowError, ErrorCodes } from '../utils/errors.js';

/**
 * Pure input normalisation for flow_generate_video.
 *
 * Every function here either returns the value Flow's UI will be set to or
 * throws a FlowError naming the allowed values. Nothing falls back silently:
 * a video costs credits, so generating something other than what was asked
 * is worse than refusing.
 */

export const DEFAULT_VIDEO_MODEL = 'Omni Flash';

// 8 s is the one duration every Flow video model offers (Veo 3.1 - Lite has no
// other), so it is the only default that never turns into an invalid pair.
export const DEFAULT_VIDEO_DURATION = '8s';

export const DEFAULT_VIDEO_RATIO = '16:9';

const MODEL_ALIASES = {
  auto: DEFAULT_VIDEO_MODEL,
  quality: 'Veo 3.1 - Quality',
  premium: 'Veo 3.1 - Quality',
  fast: 'Veo 3.1 - Fast',
  speed: 'Veo 3.1 - Fast',
  lite: 'Veo 3.1 - Lite',
  test: 'Veo 3.1 - Lite',
  flash: 'Omni Flash',
  simple: 'Omni Flash',
};

// Flow lists Omni Flash by version ("Omni 1.2 Flash", "Omni 1.1 Flash").
// "Omni Flash" means the newest listed; a versioned name pins one.
const OMNI_VERSION_PATTERN = /^omni\s+\d+(?:\.\d+)*\s+flash$/i;

/**
 * Accepts 8, "8", "8s" or "8 s" and returns "8s".
 *
 * @param {number|string|undefined|null} value
 * @param {string[]} allowed - e.g. ["4s", "6s", "8s", "10s"] from config
 */
export function normalizeDuration(value, allowed) {
  if (value === undefined || value === null) return DEFAULT_VIDEO_DURATION;

  const match = String(value).trim().match(/^(\d+)\s*s?$/i);
  const normalized = match ? `${Number(match[1])}s` : null;
  if (!normalized || !allowed.includes(normalized)) {
    throw new FlowError(
      ErrorCodes.INVALID_PARAMS,
      `Duration ${JSON.stringify(value)} is not supported. Allowed: ${allowed.join(', ')}`,
      { requested: value, allowed },
    );
  }
  return normalized;
}

/**
 * @param {string|undefined} requested - a config model name, an alias, or a
 *   versioned Omni Flash name as shown in Flow's model menu
 * @param {Record<string,string>} available - config videoModels
 */
export function resolveVideoModel(requested, available) {
  if (!requested) return DEFAULT_VIDEO_MODEL;
  const alias = MODEL_ALIASES[String(requested).toLowerCase()];
  if (alias) return alias;
  if (available[requested]) return requested;
  if (OMNI_VERSION_PATTERN.test(String(requested).trim())) return String(requested).trim();

  const names = Object.keys(available);
  throw new FlowError(
    ErrorCodes.MODEL_NOT_AVAILABLE,
    `Video model "${requested}" not available. Available: ${names.join(', ')}`,
    { requested, available: names },
  );
}

export function normalizeVideoRatio(requested, allowed) {
  const ratio = requested || DEFAULT_VIDEO_RATIO;
  if (!allowed.includes(ratio)) {
    throw new FlowError(
      ErrorCodes.RATIO_NOT_AVAILABLE,
      `Ratio ${ratio} not available for video. Available: ${allowed.join(', ')}`,
      { requested: ratio, allowed },
    );
  }
  return ratio;
}

export function normalizeQuantity(requested) {
  return Math.min(Math.max(requested || 1, 1), 4);
}

/**
 * @param {unknown} list - reference_images as received from the caller
 * @param {(p: string) => boolean} exists - injected so this stays pure
 * @returns {string[]} absolute paths
 */
export function normalizeReferenceImages(list, exists) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.some((p) => typeof p !== 'string' || !p.trim())) {
    throw new FlowError(
      ErrorCodes.INVALID_PARAMS,
      'reference_images must be an array of local file paths.',
      { received: list },
    );
  }
  const resolved = list.map((p) => path.resolve(p.trim()));
  const missing = resolved.filter((p) => !exists(p));
  if (missing.length > 0) {
    throw new FlowError(
      ErrorCodes.INVALID_PARAMS,
      `Reference image(s) not found: ${missing.join(', ')}`,
      { missing },
    );
  }
  return resolved;
}

/**
 * Flow submits the prompt on Enter, so a line break typed into the editor
 * would launch a paid generation. Line breaks become spaces.
 */
export function sanitizePromptText(prompt) {
  return String(prompt || '')
    .replace(/[ \t]*(?:\r\n|\r|\n)+[ \t]*/g, ' ')
    .trim();
}
