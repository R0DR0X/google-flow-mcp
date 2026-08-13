import fs from 'fs';
import path from 'path';
import { getPage, getContext } from '../browser/connect.js';
import { logger } from '../utils/logger.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { getFlowHome } from '../utils/config.js';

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
async function fetchMedia(context, url) {
  // context.request, not page.evaluate + fetch: these media URLs redirect to a
  // separate storage host, so an in-page fetch is a cross-origin request and
  // dies on CORS. Playwright's request client shares the context's cookie jar
  // but is not bound by the page's same-origin policy.
  const res = await context.request.get(url, { timeout: 60000 });
  if (!res.ok()) return { ok: false, status: res.status() };
  return {
    ok: true,
    contentType: res.headers()['content-type'] || '',
    body: await res.body(),
  };
}

function extensionFor(contentType) {
  if (contentType.includes('png')) return '.png';
  if (contentType.includes('webp')) return '.webp';
  if (contentType.includes('mp4')) return '.mp4';
  if (contentType.includes('gif')) return '.gif';
  return '.jpg';
}

/**
 * @param {{urls?: string[]}} args - media URLs, as returned by the generate
 *   tools. When omitted, falls back to clicking the page's download control.
 */
export async function handleDownloadLatest(args = {}) {
  const page = getPage();
  const urls = Array.isArray(args.urls) ? args.urls.filter(Boolean) : [];

  try {
    if (urls.length > 0) {
      logger.info('Downloading media by URL', { count: urls.length });
      const context = getContext();
      if (!context) {
        throw new FlowError(ErrorCodes.DOWNLOAD_FAILED, 'No browser context available.');
      }
      fs.mkdirSync(OUTPUT_DIR, { recursive: true });

      const files = [];
      const failed = [];
      for (const url of urls) {
        const result = await fetchMedia(context, url);
        if (!result || !result.ok) {
          failed.push({ url, status: result ? result.status : 'no response' });
          continue;
        }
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
      return { status: 'success', files, failed, directory: OUTPUT_DIR };
    }

    // No URLs given: fall back to the on-page control. Match the label in both
    // languages this account may be served in, plus the language-independent
    // aria-label and icon attributes.
    logger.info('No URLs supplied; falling back to the page download control');
    const downloadBtnLocator = page
      .locator(
        'button:has-text("Download"), button:has-text("Descargar"), ' +
          '[aria-label*="download" i], [aria-label*="descargar" i]',
      )
      .first();
    const visible = await downloadBtnLocator.isVisible().catch(() => false);
    if (visible) {
      await downloadBtnLocator.click();
      await page.waitForTimeout(3000);
      return { status: 'download_initiated', message: 'Download button clicked' };
    }

    await takeScreenshot(page, 'download-btn-not-found');
    return {
      status: 'not_found',
      message:
        'No download button found. Pass the "urls" argument with the image_urls ' +
        'returned by the generate tool — that path does not depend on the UI language.',
    };
  } catch (err) {
    if (err instanceof FlowError) throw err;
    throw new FlowError(ErrorCodes.DOWNLOAD_FAILED, `Download failed: ${err.message}`);
  }
}
