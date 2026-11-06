import { getPage } from '../browser/connect.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { ensureProjectInContext } from '../navigation/project-navigator.js';
import { openToolsPage, readAllTools } from '../flow-tools/tools-ui.js';

/**
 * Open the current project's tools page (/project/<id>/tools) and list the
 * tools on each of its tabs. Fails on a 404 or when the page does not open.
 */
export async function handleOpenToolsGallery(args = {}) {
  const page = getPage();
  await ensureProjectInContext(page, { name: args.project_name, campaign: args.campaign });

  await openToolsPage(page);
  const tabs = await readAllTools(page);
  return {
    status: 'opened',
    url: page.url(),
    tools: {
      mine: tabs.mine,
      templates: tabs.templates,
      community: tabs.community,
    },
    tool_count: tabs.mine.length + tabs.templates.length + tabs.community.length,
    message: 'Open one with flow_use_tool by its exact name. Opening a template makes Flow add a "Remix of …" copy to your tools.',
    screenshot: await takeScreenshot(page, 'tools-page'),
  };
}
