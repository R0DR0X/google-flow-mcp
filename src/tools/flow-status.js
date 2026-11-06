import { logger } from '../utils/logger.js';
import { getPage, isBrowserConnected, isFlowUrl } from '../browser/connect.js';
import { readSignedInAccount } from '../browser/account-check.js';
import { jobQueue } from '../queue/job-queue.js';
import { get } from '../utils/config.js';
import { takeScreenshot } from '../utils/screenshots.js';

const EXPECTED_ACCOUNT = get('expectedAccount', 'your-email@gmail.com');

export async function handleFlowStatus(args = {}) {
  const status = {
    browser: isBrowserConnected(),
    account: null,
    accountMatches: false,
    flowAccessible: false,
    oauthRequired: false,
    currentUrl: null,
    pageTitle: null,
    queue: jobQueue.getStatus(),
  };

  if (isBrowserConnected()) {
    try {
      const page = getPage();
      status.currentUrl = page.url();
      status.pageTitle = await page.title();
      status.flowAccessible = isFlowUrl(status.currentUrl);
      status.oauthRequired = status.currentUrl?.includes('accounts.google.com') || false;

      if (status.flowAccessible && !status.oauthRequired) {
        status.account = await readSignedInAccount(page);
        status.accountMatches = !!status.account
          && status.account.toLowerCase() === String(EXPECTED_ACCOUNT).toLowerCase();
      }
      if (args.full) {
        status.screenshot = await takeScreenshot(page, 'status');
      }
    } catch (err) {
      status.browserError = err.message;
    }
  }

  status.expectedAccount = EXPECTED_ACCOUNT;

  logger.info('Status check', status);
  return status;
}
