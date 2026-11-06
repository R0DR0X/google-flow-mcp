import { FlowError, ErrorCodes } from '../utils/errors.js';

/**
 * Pure input normalisation for flow_generate_image.
 */

export const DEFAULT_IMAGE_MODEL = 'Nano Banana 2';
export const DEFAULT_IMAGE_RATIO = '16:9';

/**
 * Accept a configured image model, or a version or tier Flow lists for one
 * ("Nano Banana 2.1", "Nano Banana 2 Lite" for "Nano Banana 2").
 *
 * @param {string|undefined} requested
 * @param {Record<string,string>} configured - `imageModels` from config
 */
export function resolveImageModel(requested, configured) {
  if (!requested || requested === 'auto') return DEFAULT_IMAGE_MODEL;
  const names = Object.keys(configured);
  if (names.includes(requested)) return requested;
  const isVariant = names.some((name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`^${escaped}((\\.\\d+)+| [A-Za-z]+)$`).test(requested);
  });
  if (isVariant) return requested;
  throw new FlowError(
    ErrorCodes.MODEL_NOT_AVAILABLE,
    `Model "${requested}" not available. Available: ${names.join(', ')}`,
    { requested, available: names },
  );
}

export function normalizeImageRatio(requested, allowed) {
  if (!requested) return DEFAULT_IMAGE_RATIO;
  if (allowed.includes(requested)) return requested;
  throw new FlowError(
    ErrorCodes.RATIO_NOT_AVAILABLE,
    `Ratio "${requested}" not available. Available: ${allowed.join(', ')}`,
    { requested, allowed },
  );
}

/**
 * The uuid of a Flow image URL: ".../image/<uuid>?Expires=..." today,
 * "...getMediaUrlRedirect?name=<uuid>" in the previous UI.
 */
export function imageUuid(url) {
  const match = String(url || '').match(/(?:\/image\/|[?&]name=)([0-9a-f]{8}-[0-9a-f-]{27,})/i);
  return match ? match[1] : null;
}

// Flow's grid serves images through /asb/<token>=<options>, the same image
// server options as googleusercontent: "s512-rw" is a 512 px webp thumbnail,
// "s0" the original size. Other options (video frames: "mm,22,15") are kept.
const SIZED_IMAGE = /^(https:\/\/(?:flow\.google\.com\/asb|[a-z0-9-]+\.googleusercontent\.com)\/[^?#=]+)(?:=((?:s|w|h)\d+[a-z0-9-]*))?$/i;

/** The full-size original of a Flow thumbnail URL; any other URL unchanged. */
export function fullSizeImageUrl(url) {
  if (!url) return url;
  const match = String(url).match(SIZED_IMAGE);
  return match ? `${match[1]}=s0` : url;
}

/**
 * What a generation reports for its new image tiles (readImageTiles): the
 * media uuid Flow puts on each image, and a URL that fetches it at full size.
 */
export function describeGeneratedImages(tiles) {
  return {
    uuids: tiles.map((t) => t.mediaId || imageUuid(t.src)),
    urls: tiles.map((t) => fullSizeImageUrl(t.src)),
  };
}
