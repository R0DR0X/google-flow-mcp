import fs from 'fs';
import path from 'path';
import { getPage, getContext } from '../browser/connect.js';
import { logger } from '../utils/logger.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { assertFlowMediaUrl, resolveMediaRedirect } from '../utils/safe-urls.js';
import { getFlowHome } from '../utils/config.js';
import { extractProjectId } from '../navigation/project-navigator.js';
import { fullSizeImageUrl } from '../image/image-params.js';
import {
  openProjectGrid,
  scrollGridToTop,
  readImageTiles,
  readVideoTiles,
  resolveVideoUrl,
} from '../video/flow-video-ui.js';

const OUTPUT_DIR = path.join(getFlowHome() || process.cwd(), 'downloads');

/**
 * Fetch media straight from Flow's own URLs, inside the page, so the request
 * carries the session cookies.
 *
 * The previous implementation clicked a button matched by the literal text
 * "Download". Google serves Flow in the account's language, so on a
 * non-English account that button is never found and every download fails.
 * Reading the URLs the generator already returned removes the UI — and
 * therefore the language — from the path entirely.
 */
async function fetchMedia(context, mediaUrl) {
  let url = assertFlowMediaUrl(mediaUrl);
  // context.request, not page.evaluate + fetch: these media URLs redirect to a
  // separate storage host, so an in-page fetch is a cross-origin request and
  // dies on CORS. Playwright's request client shares the context's cookie jar
  // but is not bound by the page's same-origin policy.
  // Redirects are followed here so that every hop is checked before it is sent.
  let res = await context.request.get(url, { timeout: 60000, maxRedirects: 0 });
  for (let hops = 0; hops < MAX_REDIRECTS && REDIRECT_STATUS.has(res.status()) && res.headers().location; hops += 1) {
    url = resolveMediaRedirect(res.headers().location, url);
    res = await context.request.get(url, { timeout: 60000, maxRedirects: 0 });
  }
  if (!res.ok()) return { ok: false, status: res.status() };
  const contentType = res.headers()['content-type'] || '';
  // A sign-in page or an API answer is not media, even with status 200.
  if (contentType && !/^(?:image|video)\/|^(?:application|binary)\/octet-stream\b/i.test(contentType)) {
    return { ok: false, status: `unexpected content type ${contentType}` };
  }
  return {
    ok: true,
    contentType,
    body: await res.body(),
  };
}

const MAX_REDIRECTS = 10;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

function extensionFor(contentType) {
  if (contentType.includes('png')) return '.png';
  if (contentType.includes('webp')) return '.webp';
  if (contentType.includes('mp4')) return '.mp4';
  if (contentType.includes('gif')) return '.gif';
  return '.jpg';
}

const PASS_URLS =
  'Pass the "urls" argument with the image_urls or video_urls returned by the generate tool.';

/**
 * Put the image and video tiles back in page order. `order` lists the type of
 * every media tile as the page shows them; the k-th "image" in it is the k-th
 * image tile, and likewise for videos.
 */
export function orderMediaTiles(order, images, videos) {
  const next = { image: 0, video: 0 };
  const pools = { image: images, video: videos };
  return order
    .map((type) => {
      const tile = pools[type]?.[next[type]];
      next[type] += 1;
      return tile ? { ...tile, type } : null;
    })
    .filter(Boolean);
}

/** The `count` newest finished media (Flow lists the most recent first). */
export function pickLatestMedia(tiles, count = 1) {
  return tiles.filter((t) => t.key).slice(0, count);
}

const noMedia = (why) => new FlowError(ErrorCodes.DOWNLOAD_FAILED, `${why} ${PASS_URLS}`);

/**
 * URLs of the newest media in the project the tab is in, read off the grid
 * tiles. A video tile shows a thumbnail until hovered, so its mp4 URL is
 * resolved by hovering it.
 */
async function latestMediaUrls(page, count) {
  if (!extractProjectId(new URL(page.url()).pathname)) {
    throw noMedia(`The tab is not inside a Flow project (${page.url()}), so there is no "latest" media.`);
  }
  await openProjectGrid(page);
  await scrollGridToTop(page);
  const order = await page.evaluate(() => [...document.querySelectorAll('flow-image-tile, flow-video-tile')]
    .map((tile) => (tile.tagName.toLowerCase() === 'flow-video-tile' ? 'video' : 'image'))).catch(() => []);
  const tiles = orderMediaTiles(order, await readImageTiles(page), await readVideoTiles(page));
  const latest = pickLatestMedia(tiles, count);

  const urls = [];
  for (const tile of latest) {
    const url = tile.type === 'video' ? await resolveVideoUrl(page, tile.key) : fullSizeImageUrl(tile.src);
    if (url) urls.push(url);
  }
  if (urls.length === 0) {
    await takeScreenshot(page, 'download-no-media');
    throw noMedia('No finished image or video was found in the current Flow project.');
  }
  logger.info('Newest project media resolved', { count: urls.length, types: latest.map((t) => t.type) });
  return urls;
}

/**
 * @param {{urls?: string[], count?: number}} args - media URLs, as returned by
 *   the generate tools. When omitted, the `count` newest finished media of the
 *   current project are read off its grid and fetched the same way.
 */
export async function handleDownloadLatest(args = {}) {
  const page = getPage();
  let urls = Array.isArray(args.urls) ? args.urls.filter(Boolean) : [];

  try {
    if (urls.length === 0) {
      // No URLs: read the newest tiles' URLs off the grid. The previous
      // fallback clicked a page-level "Download" control that the current UI
      // does not have (it lives in each tile's menu, labelled in the
      // account's language).
      const count = Math.min(Math.max(Number.parseInt(args.count, 10) || 1, 1), 10);
      logger.info('No URLs supplied; downloading the newest media of the current project', { count });
      urls = await latestMediaUrls(page, count);
    }

    // A grid thumbnail URL (an older result, or one copied off the page)
    // still saves the full-size original.
    urls = urls.map(fullSizeImageUrl);
    logger.info('Downloading media by URL', { count: urls.length });
    const context = getContext();
    if (!context) {
      throw new FlowError(ErrorCodes.DOWNLOAD_FAILED, 'No browser context available.');
    }

    const files = [];
    const failed = [];
    for (const url of urls) {
      let result;
      try {
        result = await fetchMedia(context, url);
      } catch (err) {
        // A refused URL is reported; the others may be videos already paid for.
        if (err.code !== ErrorCodes.INVALID_PARAMS) throw err;
        result = { ok: false, status: err.message };
      }
      if (!result || !result.ok) {
        failed.push({ url, status: result ? result.status : 'no response' });
        continue;
      }
      fs.mkdirSync(OUTPUT_DIR, { recursive: true });
      const name = `flow-${Date.now()}-${files.length}${extensionFor(result.contentType)}`;
      const target = path.join(OUTPUT_DIR, name);
      fs.writeFileSync(target, result.body);
      files.push(target);
    }

    if (files.length === 0) {
      throw new FlowError(
        ErrorCodes.DOWNLOAD_FAILED,
        `None of the ${urls.length} URL(s) could be fetched: ${JSON.stringify(failed)}`,
      );
    }
    return { status: 'success', files, failed, urls, directory: OUTPUT_DIR };
  } catch (err) {
    if (err instanceof FlowError) throw err;
    throw new FlowError(ErrorCodes.DOWNLOAD_FAILED, `Download failed: ${err.message}`);
  }
}
