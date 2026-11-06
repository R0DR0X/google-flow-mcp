import { logger } from '../utils/logger.js';
import { get } from '../utils/config.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { getPage } from './connect.js';

const EXPECTED_ACCOUNT = get('expectedAccount', 'your-email@gmail.com');

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

/**
 * Pick the signed-in email out of the page's accessible labels.
 *
 * Flow's account control is an empty link whose aria-label carries the email,
 * e.g. "Cuenta de Google: Name (user@gmail.com), Membresía de Google", so its
 * text content is useless. Labels that mention Google are preferred, in case
 * some other control happens to show an address.
 */
export function extractAccountEmail(labels) {
  const withEmail = labels.filter((label) => label && EMAIL.test(label));
  const best = withEmail.find((label) => /google/i.test(label)) || withEmail[0];
  return best ? best.match(EMAIL)[0] : null;
}

/** The email of the Google account signed in on the page, or null. */
export async function readSignedInAccount(page) {
  const labels = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[aria-label], [data-account-email]'))
      .map((el) => el.getAttribute('data-account-email') || el.getAttribute('aria-label') || '')
  );
  return extractAccountEmail(labels);
}

/**
 * Check the signed-in account against expectedAccount.
 * - match: { verified: true, account, method: 'verified' }
 * - another account: throws WRONG_GOOGLE_ACCOUNT
 * - nothing readable: { verified: false, account: null, method: 'not_found' }
 */
export async function verifyAccount(page = getPage(), expected = EXPECTED_ACCOUNT) {
  logger.info('Verifying Google account on Flow', { expectedAccount: expected });

  let account;
  try {
    account = await readSignedInAccount(page);
  } catch (err) {
    throw new FlowError(ErrorCodes.PLAYWRIGHT_ERROR, `Failed to verify account: ${err.message}`);
  }

  if (!account) {
    logger.warn('No signed-in account visible on the page', { url: page.url().substring(0, 80) });
    return {
      verified: false,
      account: null,
      expectedAccount: expected,
      method: 'not_found',
      message: 'No signed-in Google account is visible on the current page. Open a Flow page and check again.',
    };
  }

  if (account.toLowerCase() !== String(expected).toLowerCase()) {
    await takeScreenshot(page, 'wrong-account');
    throw new FlowError(
      ErrorCodes.WRONG_GOOGLE_ACCOUNT,
      `Wrong Google account detected. Expected ${expected}, found ${account}.`,
      { expectedAccount: expected, account }
    );
  }

  logger.info('Account verified from the account control', { account });
  return { verified: true, account, method: 'verified' };
}
