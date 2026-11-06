import { getPage } from '../browser/connect.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { ensureProjectInContext } from '../navigation/project-navigator.js';
import { requireTool } from '../flow-tools/tool-rules.js';
import {
  openToolsPage,
  readAllTools,
  openToolCard,
  assertOnTool,
  readAppletElements,
  fillAppletParams,
} from '../flow-tools/tools-ui.js';

/**
 * Open a Flow tool by its exact name and optionally fill its inputs. Never
 * presses the tool's Generate: what a tool spends is not known in advance.
 */
export async function handleUseFlowTool(args = {}) {
  const toolName = typeof args.tool_name === 'string' ? args.tool_name.trim() : '';
  if (!toolName) {
    throw new FlowError(ErrorCodes.INVALID_PARAMS, 'tool_name is required: the exact name of a Flow tool (see flow_open_tools_gallery).');
  }
  if (args.params !== undefined && (typeof args.params !== 'object' || args.params === null || Array.isArray(args.params))) {
    throw new FlowError(ErrorCodes.INVALID_PARAMS, 'params must be an object of input label → value.');
  }

  const page = getPage();
  await ensureProjectInContext(page, { name: args.project_name, campaign: args.campaign });
  const { id: projectId } = await openToolsPage(page);
  const choice = requireTool(await readAllTools(page), toolName);
  const tool = await openToolCard(page, projectId, choice);

  let params = { filled: [], not_found: [] };
  if (args.params && Object.keys(args.params).length > 0) {
    await assertOnTool(page, projectId, tool.toolId);
    params = await fillAppletParams(tool.frame, args.params);
  }

  return {
    status: 'tool_opened',
    tool: choice.name,
    found_in: choice.tab,
    tool_title: tool.title,
    tool_id: tool.toolId,
    url: tool.url,
    created_tool: choice.tab !== 'mine',
    params_filled: params.filled,
    params_not_found: params.not_found,
    elements: await readAppletElements(tool.frame),
    message: choice.tab === 'mine'
      ? `Opened your tool "${choice.name}". Nothing was generated.`
      : `Opened the ${choice.tab === 'templates' ? 'template' : 'community tool'} "${choice.name}"; Flow may add it to your tools as "${tool.title}". Nothing was generated.`,
    screenshot: await takeScreenshot(page, `tool-${choice.name.replace(/\W+/g, '-')}`),
  };
}
