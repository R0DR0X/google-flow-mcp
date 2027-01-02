import { FlowError, ErrorCodes } from './errors.js';
import { isFlowUrl } from '../browser/connect.js';

/**
 * Tool arguments come from an LLM, which may be repeating text from a web page.
 * The browser behind them is signed in to the owner's Google account, so a URL
 * is only opened or fetched when it belongs to Flow.
 */

// Hosts Flow serves generated media from, or redirects to.
const MEDIA_HOSTS = new Set([
  'flow.google.com',
  'flow-content.google',
  'labs.google',
  'storage.googleapis.com',
]);

/** A plain https URL on the default port and without credentials, or null. */
function parseHttps(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password) return null;
  return parsed;
}

function refuse(url, expected) {
  return new FlowError(ErrorCodes.INVALID_PARAMS,
    `Refusing to open ${String(url).substring(0, 200)}: ${expected}`, { url: String(url).substring(0, 200) });
}

export function assertFlowPageUrl(url) {
  if (!parseHttps(url) || !isFlowUrl(url)) throw refuse(url, 'only https Google Flow pages are allowed.');
  return url;
}

export function assertFlowMediaUrl(url) {
  const parsed = parseHttps(url);
  if (!parsed || !(MEDIA_HOSTS.has(parsed.hostname) || parsed.hostname.endsWith('.googleusercontent.com'))) {
    throw refuse(url, 'only https media URLs served by Google Flow can be downloaded.');
  }
  return url;
}
