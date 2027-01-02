import fs from 'fs';
import { logger } from '../utils/logger.js';
import { getPage } from '../browser/connect.js';
import { jobQueue } from '../queue/job-queue.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { saveMetadata } from '../utils/file-manager.js';
import { assertImageFiles } from '../utils/image-file.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { ensureProjectInContext } from '../navigation/project-navigator.js';
import { planGridArchitect, chooseGridArchitect, checkToolCost } from '../flow-tools/tool-rules.js';
import { openToolsPage, readAllTools, openToolCard } from '../flow-tools/tools-ui.js';
import { stageGridArchitect, readCostTexts, runGridArchitect } from '../flow-tools/grid-architect-ui.js';

/**
 * Run Grid Architect: open the account's copy of the tool (or the template),
 * fill its own fields inside the tool frame, and stop there unless
 * auto_confirm is true and Flow shows the run is free (image engine, no
 * credit cost). Never touches the project's main prompt or its Generate.
 */
export async function handleUseGridArchitect(args = {}) {
  const plan = planGridArchitect(args, (p) => fs.existsSync(p));
  assertImageFiles(plan.references);
  const job = jobQueue.createJob('grid_architect', {
    theme_prompt: plan.theme,
    shots: plan.shots.length,
    auto_confirm: plan.autoConfirm,
    project_name: args.project_name,
    campaign: args.campaign,
  });

  try {
    jobQueue.startJob(job.id);
    const page = getPage();
    await ensureProjectInContext(page, { name: args.project_name, campaign: args.campaign });

    const { id: projectId } = await openToolsPage(page);
    const choice = chooseGridArchitect(await readAllTools(page));
    const tool = await openToolCard(page, projectId, choice);
    const where = { projectId, toolId: tool.toolId };

    const staged = await stageGridArchitect(page, tool.frame, where, plan);
    const cost = checkToolCost({ engine: staged.engine, texts: await readCostTexts(page, tool.frame) });
    const summary = {
      type: 'grid_architect',
      tool: tool.title,
      tool_id: tool.toolId,
      tool_url: tool.url,
      created_tool: choice.createsTool,
      mode: plan.mode,
      theme_prompt: plan.theme,
      shot_prompts: plan.shots,
      engine: staged.engine,
      ratio: staged.ratio,
      visual_logic: staged.visualLogic,
      references_added: staged.references.added,
      references_reused: staged.references.reused,
      credits_estimate: cost.credits,
      run_is_free: cost.free,
    };

    let result;
    if (!plan.autoConfirm) {
      result = {
        status: 'ready_for_confirmation',
        ...summary,
        credits_consumed: false,
        message: cost.free
          ? 'Grid Architect is filled in; nothing was generated. Call again with auto_confirm=true to run it.'
          : `Grid Architect is filled in; nothing was generated. Running it would not be free: ${cost.reason}`,
      };
    } else if (!cost.free) {
      const screenshot = await takeScreenshot(page, 'grid-architect-not-free');
      throw new FlowError(ErrorCodes.MANUAL_VERIFICATION_REQUIRED,
        `Refusing to run Grid Architect: ${cost.reason} It is left filled in for the owner to review.`,
        { ...summary, screenshot });
    } else {
      const run = await runGridArchitect(page, tool.frame, where);
      result = {
        status: run.finished ? 'success' : 'submitted',
        ...summary,
        new_images: run.newImages,
        credits_consumed: false,
        message: run.finished
          ? `Grid Architect made ${run.newImages} image(s); they are in the tool at ${tool.url}.`
          : `Grid Architect was started but no new image showed up yet; check the tool at ${tool.url}.`,
      };
    }
    result.screenshot = await takeScreenshot(page, 'grid-architect-ready');
    logger.info('Grid Architect done', { status: result.status, mode: plan.mode });

    saveMetadata(job.id, { ...summary, status: result.status, projectName: args.project_name, campaign: args.campaign });
    jobQueue.completeJob(job.id, result);
    return result;
  } catch (err) {
    await takeScreenshot(getPage(), 'grid-architect-error');
    jobQueue.failJob(job.id, err);
    throw err;
  }
}
