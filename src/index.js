#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ErrorCode,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { logger } from './utils/logger.js';
import { launchKiaraProfile, navigateToFlow, attachToRunningChrome } from './browser/launch-profile.js';
import { getPage, getBrowser, setBrowser, closeBrowser as closeBrowserConnection, isBrowserConnected } from './browser/connect.js';
import { verifyAccount as checkAccount } from './browser/account-check.js';
import { handleFlowOpen } from './tools/flow-open.js';
import { handleFlowStatus } from './tools/flow-status.js';
import { handleGenerateImage } from './tools/generate-image.js';
import { handleGenerateVideo } from './tools/generate-video.js';
import { handleCompileVideoPrompt, COMPILE_VIDEO_PROMPT_TOOL } from './tools/compile-video-prompt.js';
import { handleDownloadLatest } from './tools/download-latest.js';
import { handleCreateCharacter } from './tools/create-character.js';
import { handleImportCharacter } from './tools/import-character.js';
import { handleOpenCharacters } from './tools/open-characters.js';
import { handleCreateScene } from './tools/create-scene.js';
import { handleOpenToolsGallery } from './tools/open-tools-gallery.js';
import { handleUseGridArchitect } from './tools/grid-architect.js';
import { handleDiscoverUi } from './tools/discover-ui.js';
import { handleListMentionOptions } from './tools/list-mentions.js';
import { handleUseFlowTool } from './tools/use-flow-tool.js';
import { jobQueue } from './queue/job-queue.js';
import { withTabLock, toolNeedsTab, readTabLock } from './queue/tab-lock.js';
import { takeScreenshot } from './utils/screenshots.js';
import fs from 'fs';
import path from 'path';

const TOOL_DEFINITIONS = [
  {
    name: 'flow_connect',
    description: 'Attach to the shared Chrome over CDP (launching Chrome with the configured profile only if none is running) and verify the signed-in account. A tab already on Flow is used as is, even inside a project; Flow home is opened only when no tab is on Flow. Other tools connect on their own, so this is optional.',
    inputSchema: {
      type: 'object',
      properties: {
        headless: { type: 'boolean', description: 'Launch in headless mode when Chrome has to be started (not recommended, Google Flow needs visible browser).', default: false },
        open_flow: { type: 'boolean', description: 'Open Flow home when the tab is not on Flow yet. A tab already on Flow is never navigated.', default: true },
      },
    },
  },
  {
    name: 'flow_disconnect',
    description: 'Detach this MCP process from Chrome. The shared Chrome and its tabs stay open; nothing is navigated.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'flow_status',
    description: 'Report the connection: whether Chrome is attached (it attaches to a running Chrome but never launches one or navigates), the current tab URL, whether it is on Flow (flow.google.com), the signed-in account and whether it matches the expected one, and this process\'s job queue. Waits for the shared tab like any page tool.',
    inputSchema: {
      type: 'object',
      properties: {
        full: { type: 'boolean', description: 'Also save a screenshot of the current tab and return its path.', default: false },
      },
    },
  },
  {
    name: 'flow_account_check',
    description: 'Read the signed-in Google account from Flow\'s account control and compare it with the configured expectedAccount. Returns method "verified" only on a real match, "not_found" (verified false) when no account is visible, and fails with WRONG_GOOGLE_ACCOUNT on a different account.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'flow_discover_ui',
    description: 'Open a Google Flow page and list its interactive elements (buttons, inputs, links, headings; for Grid Architect also the inputs inside the tool). Pages: main (Flow home), image-generation / video-generation (the project grid), characters / scenes / images / all-media (filters of the project grid sidebar), tools-gallery (/project/<id>/tools), grid-architect (your copy of Grid Architect, or the template). Fails on a 404. Writes what it found to the gitignored config/selectors.discovered.json; the tracked config/selectors.map.json is never written. Nothing is generated.',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'string', enum: ['main', 'image-generation', 'video-generation', 'characters', 'scenes', 'images', 'all-media', 'tools-gallery', 'grid-architect'], description: 'Page to discover. Every page except main is inside the current project (or the one project_name/campaign select).', default: 'main' },
        project_name: { type: 'string', description: 'Project to use for project pages (will reuse existing project with same campaign, or create new).' },
        campaign: { type: 'string', description: 'Campaign identifier for project matching, for project pages.' },
        url: { type: 'string', description: 'Exact Flow URL to open instead of the page\'s own.' },
      },
      required: ['page'],
    },
  },
  {
    name: 'flow_generate_image',
    description: 'Generate images in Google Flow. Images do NOT draw down the monthly credit pool — only video does. By default (auto_confirm=false): switches to Image mode, selects model/ratio, attaches reference_images as ingredients, fills the prompt and returns "ready_for_confirmation". Does NOT click Generate. When auto_confirm=true: first verifies the UI is in IMAGE mode (not Video), that Flow shows a cost of 0 credits with the references attached, and that the model is the requested image model, THEN clicks Generate, waits for the images, and saves them to disk in the same call — no separate flow_download_latest needed. NANO/BANANA image models only.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The text prompt for image generation.' },
        model: { type: 'string', description: 'Nano Banana Pro (best fidelity, use it for video keyframes), Nano Banana 2 (resolves to the newest 2.x version Flow lists) or Nano Banana 2 Lite.', default: 'Nano Banana 2' },
        auto_confirm: { type: 'boolean', description: 'If false (default): only prepares, generates nothing. If true: verifies that Image mode is active, THEN clicks Generate. Image generation does not consume credits.', default: false },
        download: { type: 'boolean', description: 'Save the generated images to disk as part of this call (default true). Set false to only get the URLs back.', default: true },
        ratio: { type: 'string', description: 'Aspect ratio: 1:1, 16:9, 9:16, 4:3, 3:4. For a video keyframe use the ratio flow_compile_video_prompt returned.', default: '16:9' },
        reference_images: { type: 'array', items: { type: 'string' }, description: 'Local image paths attached as ingredient chips before Generate. An image whose file name the project already holds is picked from Flow\'s picker instead of uploaded again. Missing files fail before Flow is touched.' },
        ingredients: { type: 'array', items: { type: 'string' }, description: 'Names of existing project images/characters to reference via "@name" (e.g., ["Bob the Astronaut", "Image 3"]). Use flow_list_mention_options to discover available names.' },
        brand: { type: 'string', description: 'Brand context for automatic model selection: premium, standard.' },
        project_name: { type: 'string', description: 'Name for the project (will reuse existing project with same campaign, or create new).' },
        campaign: { type: 'string', description: 'Campaign identifier for project matching (e.g., "summer-2026", "new-collection").' },
      },
      required: ['prompt'],
    },
  },
  COMPILE_VIDEO_PROMPT_TOOL,
  {
    name: 'flow_generate_video',
    description: 'Generate a video in Google Flow. Build the prompt first with flow_compile_video_prompt and pass its prompt, model, ratio and duration unchanged. By default (auto_confirm=false) it only stages the generation: fills the prompt, selects model/ratio/duration, attaches reference images and returns "ready_for_confirmation" with Flow\'s credits_estimate, spending nothing. auto_confirm=true clicks Generate, which CONSUMES VIDEO CREDITS, waits for the video and saves the mp4 to disk; use it only after the owner approved the cost.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The video prompt, normally the `prompt` returned by flow_compile_video_prompt.' },
        model: { type: 'string', description: 'Omni Flash (newest listed version), Omni 1.2 Flash, Omni 1.1 Flash, Veo 3.1 - Lite, Veo 3.1 - Fast or Veo 3.1 - Quality. Aliases: auto, flash, lite, fast, quality.', default: 'Omni Flash' },
        ratio: { type: 'string', enum: ['9:16', '16:9'], description: 'Aspect ratio.', default: '16:9' },
        duration: { anyOf: [{ type: 'number' }, { type: 'string' }], description: 'Clip length: 8, "8" or "8s". Omni Flash offers 4/6/8/10 s, Veo 3.1 models 8 s only. Unsupported values are rejected.', default: 8 },
        quantity: { type: 'integer', minimum: 1, maximum: 4, description: 'Number of videos to generate (each one costs credits).', default: 1 },
        auto_confirm: { type: 'boolean', description: 'false (default): stage only, spend nothing. true: click Generate (consumes video credits), wait and download the mp4.', default: false },
        reference_images: { type: 'array', items: { type: 'string' }, description: 'Local image paths attached as Ingredients, e.g. the keyframe saved by flow_generate_image. Omni Flash takes up to 7, Veo 3.1 Lite/Fast up to 3, Veo 3.1 Quality none.' },
        ingredients: { type: 'array', items: { type: 'string' }, description: 'Names of existing project images/characters to reference via "@name" (e.g., ["Bob the Astronaut", "Image 3"]). Use flow_list_mention_options to discover available names.' },
        use_character: { type: 'string', description: 'Name of a single project character to reference via "@name" (added in addition to ingredients).' },
        use_scene: { type: 'string', description: 'Name of a single project scene to reference via "@name" (added in addition to ingredients).' },
        project_name: { type: 'string', description: 'Name for the project (will reuse existing project with same campaign, or create new).' },
        campaign: { type: 'string', description: 'Campaign identifier for project matching (e.g., "summer-2026", "new-collection").' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'flow_download_latest',
    description:
      'Save generated media to disk by URL, with the session cookies, whatever language Flow is served in. Pass "urls" with the image_urls or video_urls returned by a generate tool. With no "urls" it saves the newest finished media (count, default 1) of the project the tab is in, read off the project grid; when the tab is not in a project or the grid has no finished media it fails with an error telling you to pass "urls".',
    inputSchema: {
      type: 'object',
      properties: {
        urls: {
          type: 'array',
          items: { type: 'string' },
          description: 'Media URLs returned by flow_generate_image / flow_generate_video.',
        },
        count: { type: 'integer', minimum: 1, maximum: 10, description: 'Without urls: how many of the newest media of the current project to save.', default: 1 },
      },
    },
  },
  {
    name: 'flow_create_character',
    description: 'Create a character in the project through Flow\'s new character form (/project/<id>/character), whether or not the project already has characters. Uploads reference_images as ingredients and types the description into that form only, never into the main project prompt. With auto_confirm (default true) it submits the form only when Flow shows no credit cost (an image model such as Nano Banana and no credit estimate above 0), refusing with an error otherwise, then names the new character. auto_confirm=false fills the form and returns "ready_for_confirmation".',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Character name, set on the new character after it is created.' },
        description: { type: 'string', description: 'Character description/prompt. Line breaks become spaces.' },
        reference_images: { type: 'array', items: { type: 'string' }, description: 'Local image paths uploaded as ingredients of the character prompt. Missing files fail before Flow is touched.' },
        project_name: { type: 'string', description: 'Name for the project (will reuse existing project with same campaign, or create new).' },
        campaign: { type: 'string', description: 'Campaign identifier for project matching (e.g., "summer-2026", "new-collection").' },
        auto_confirm: { type: 'boolean', description: 'true (default): submit when Flow shows no credit cost, refuse otherwise. false: fill the form and return "ready_for_confirmation" without creating anything.', default: true },
      },
      required: ['name', 'description'],
    },
  },
  {
    name: 'flow_import_character',
    description: 'Create a character from a JSON file ({"name", "description", "image_path" or "reference_images"}; image paths may be relative to the file) through the same form and cost rules as flow_create_character. A missing or invalid file fails with INVALID_PARAMS before Flow is touched.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Path to the character JSON file.' },
        auto_confirm: { type: 'boolean', description: 'Same as flow_create_character: true (default) submits when free, false only fills the form.', default: true },
        project_name: { type: 'string', description: 'Name for the project (will reuse existing project with same campaign, or create new).' },
        campaign: { type: 'string', description: 'Campaign identifier for project matching (e.g., "summer-2026", "new-collection").' },
      },
      required: ['file_path'],
    },
  },
  {
    name: 'flow_open_characters',
    description: 'Open the project\'s characters (the sidebar Characters filter of the project grid) and return their names. A project with no characters opens Flow\'s new character form, reported as view "new_character_form" with an empty list. Fails instead of reporting "opened" when Flow shows a 404 or does not change view.',
    inputSchema: {
      type: 'object',
      properties: {
        project_name: { type: 'string', description: 'Name for the project (will reuse existing project with same campaign, or create new).' },
        campaign: { type: 'string', description: 'Campaign identifier for project matching (e.g., "summer-2026", "new-collection").' },
      },
    },
  },
  {
    name: 'flow_list_mention_options',
    description: 'List what can be referenced via "@name" in the project\'s prompt (images, characters, uploads…): types "@" in the main prompt, reads Flow\'s reference picker and closes it, leaving the prompt as it was. Returns references as {name, type, type_label} with clean names, plus a plain names list. Fails when the picker does not open.',
    inputSchema: {
      type: 'object',
      properties: {
        project_name: { type: 'string', description: 'Name for the project (will reuse existing project with same campaign, or create new).' },
        campaign: { type: 'string', description: 'Campaign identifier for project matching (e.g., "summer-2026", "new-collection").' },
      },
    },
  },
  {
    name: 'flow_create_scene',
    description: 'Create an empty, named scene in the project (Flow\'s add menu > New scene; free). A Flow scene is a video timeline: until it has a clip its prompt box is read-only, so the prompt is only used as the scene name when no name is given, and characters cannot be attached (they are returned in characters_not_attached). Nothing is generated. To fill a scene, generate clips with flow_generate_video (use_character; costs video credits) and add them in Flow.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Scene name. Defaults to the prompt, cut to 60 characters.' },
        prompt: { type: 'string', description: 'What the scene is about; used as its name when no name is given. Not typed into Flow.' },
        characters: { type: 'array', items: { type: 'string' }, description: 'Character names meant for the scene. Flow cannot attach them to an empty scene; they are reported back, not attached.' },
        project_name: { type: 'string', description: 'Name for the project (will reuse existing project with same campaign, or create new).' },
        campaign: { type: 'string', description: 'Campaign identifier for project matching (e.g., "summer-2026", "new-collection").' },
      },
    },
  },
  {
    name: 'flow_open_tools_gallery',
    description: 'Open the current project\'s tools page (/project/<id>/tools) and return the tool names on its three tabs: your tools (mine), templates and community. Fails instead of reporting "opened" when Flow shows a 404 or the page does not open. Nothing is created or generated.',
    inputSchema: {
      type: 'object',
      properties: {
        project_name: { type: 'string', description: 'Name for the project (will reuse existing project with same campaign, or create new).' },
        campaign: { type: 'string', description: 'Campaign identifier for project matching (e.g., "summer-2026", "new-collection").' },
      },
    },
  },
  {
    name: 'flow_use_grid_architect',
    description: 'Set up Grid Architect, Flow\'s image-grid tool: opens your copy of it from the tools page (opening the template instead makes Flow add a "Remix of Grid Architect" tool to your account), then fills the tool\'s own fields: engine, ratio, visual logic, the theme (Unified Theme mode) or one box per shot (Sequence mode, each shot prefixed with the theme; 2x2 grid up to 4 shots, 3x3 up to 9), and references through Flow\'s media dialog. Never types into the project prompt. auto_confirm=false (default) stops there and returns "ready_for_confirmation". auto_confirm=true presses the tool\'s Generate only when the engine is an image model and Flow shows no credit cost above 0; otherwise it fails and leaves the tool filled in.',
    inputSchema: {
      type: 'object',
      properties: {
        theme_prompt: { type: 'string', description: 'Overall prompt for the grid.' },
        shot_prompts: { type: 'array', items: { type: 'string' }, maxItems: 9, description: 'One prompt per shot (up to 9). Switches Grid Architect to Sequence mode.' },
        engine: { type: 'string', description: 'Image engine Grid Architect offers: Nano Banana 2 or Nano Banana Pro. Unchanged when omitted.' },
        ratio: { type: 'string', enum: ['1:1', '16:9', '9:16', '4:3', '3:4'], description: 'Aspect ratio of every shot. Unchanged when omitted.' },
        visual_logic: { type: 'string', description: 'Visual logic as Grid Architect lists it, e.g. Style from References, Ultra Realistic, Cinematic Movie, Film Noir, Anime / Manga.' },
        references: { type: 'array', items: { type: 'string' }, description: 'Local image paths added as Global References. An image the project already holds (same file name) is reused.' },
        auto_confirm: { type: 'boolean', description: 'false (default): fill in only. true: press Generate when the run is free (image engine, no credit cost shown).', default: false },
        project_name: { type: 'string', description: 'Name for the project (will reuse existing project with same campaign, or create new).' },
        campaign: { type: 'string', description: 'Campaign identifier for project matching (e.g., "summer-2026", "new-collection").' },
      },
      required: ['theme_prompt'],
    },
  },
  {
    name: 'flow_use_tool',
    description: 'Open a Flow tool by its exact name, as flow_open_tools_gallery lists it (your tools first, then templates, then community; opening a template or community tool makes Flow add a copy to your tools). Optionally fill the tool\'s own inputs. Never presses the tool\'s Generate and never types into the project prompt. An unknown name fails, naming close matches.',
    inputSchema: {
      type: 'object',
      properties: {
        tool_name: { type: 'string', description: 'Exact tool name, e.g. "Remix of Grid Architect", "Image Editor".' },
        params: { type: 'object', description: 'Optional values for the tool\'s inputs, keyed by the input\'s placeholder, label or name (case-insensitive). Keys that match nothing are returned in params_not_found.' },
        project_name: { type: 'string', description: 'Name for the project (will reuse existing project with same campaign, or create new).' },
        campaign: { type: 'string', description: 'Campaign identifier for project matching (e.g., "summer-2026", "new-collection").' },
      },
      required: ['tool_name'],
    },
  },
  {
    name: 'flow_screenshot',
    description: 'Take a screenshot of the current Google Flow page.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Custom name for the screenshot file.', default: 'manual' },
      },
    },
  },
  {
    name: 'flow_queue_status',
    description: 'Check this MCP process\'s job queue (active job and recent completed/failed history) and who currently holds the shared Flow tab across all MCP processes (tabLock: tool, pid, age). Does not touch the browser.',
    inputSchema: {
      type: 'object',
      properties: {
        history_limit: { type: 'number', description: 'Number of recent history entries to return.', default: 5 },
      },
    },
  },
  {
    name: 'flow_queue_reset',
    description: 'Forcefully reset this MCP process\'s in-memory job queue, for a job stuck in "running". It does not touch the browser and cannot clear another process\'s jobs or its hold on the shared tab (that lock frees itself when its holder exits or goes stale).',
    inputSchema: { type: 'object', properties: {} },
  },
];

/**
 * Attach to Chrome when a tool needs a page and none is live.
 *
 * The MCP process outlives any single conversation, and its cached CDP session
 * dies whenever Chrome restarts. Without this, the first tool call after a
 * restart fails with BROWSER_NOT_CONNECTED and recovery depends on the caller
 * remembering to invoke flow_connect first — a runbook step that an LLM caller
 * will eventually skip. Reconnecting here makes the failure self-healing.
 */
async function ensureBrowserConnected() {
  if (isBrowserConnected()) return;
  logger.info('No live browser session; connecting before running the tool');
  const result = await launchKiaraProfile(false);
  if (result.browser) setBrowser(result.browser);
  await navigateToFlow(getPage());
}

/**
 * Attach to an already running Chrome for flow_status, which must report the
 * state, not create it: it never launches Chrome and never navigates.
 */
async function attachIfChromeRunning() {
  if (isBrowserConnected()) return;
  try {
    await attachToRunningChrome();
  } catch (err) {
    logger.info('No running Chrome to attach to', { error: err.message });
  }
}

function tabLockSummary() {
  const holder = readTabLock();
  if (!holder) return null;
  return { tool: holder.tool, pid: holder.pid, startedAt: holder.startedAt, ageMs: holder.ageMs };
}

async function handleToolCall(name, args) {
  logger.info('Tool called', { tool: name, args: args ? JSON.stringify(args).substring(0, 200) : 'none' });

  // Pure tools never connect, navigate or wait for the tab.
  if (!toolNeedsTab(name)) return runTool(name, args);

  // Every other tool drives the one Chrome tab that all MCP processes share,
  // so it holds the cross-process tab lock for its whole run.
  return withTabLock(name, async () => {
    if (name === 'flow_status') {
      await attachIfChromeRunning();
    } else if (name !== 'flow_connect') {
      await ensureBrowserConnected();
    }
    return runTool(name, args);
  });
}

async function runTool(name, args) {
  switch (name) {
    case 'flow_connect': {
      const result = await launchKiaraProfile(args?.headless || false);
      if (result.browser) setBrowser(result.browser);
      const page = getPage();
      let oauthRequired = false;
      if (args?.open_flow !== false) {
        const navResult = await navigateToFlow(page);
        if (navResult && navResult.authenticated === false) {
          oauthRequired = true;
        }
      }
      const url = page.url();
      let accountCheck = null;
      try {
        accountCheck = await checkAccount(page);
      } catch (e) {
        accountCheck = { verified: false, error: e.message };
      }
      if (oauthRequired) {
        return { content: [{ type: 'text', text: JSON.stringify({
          status: 'oauth_required',
          message: 'Google Flow requires OAuth authentication. Open Chrome Default manually once:\n'
            + '  1. Launch: google-chrome --profile-directory="Default"\n'
            + '  2. Navigate to: https://labs.google/fx/tools/flow/tools/grid-architect\n'
            + '  3. Complete the Google sign-in (one time)\n'
            + '  4. Retry this MCP tool in headless mode',
          browserType: 'Chrome Default',
          account: accountCheck?.account || null,
          url: page.url().substring(0, 100),
          accountVerified: accountCheck,
        }, null, 2) }] };
      }
      return { content: [{ type: 'text', text: JSON.stringify({
        status: 'connected',
        browserType: 'Chrome Default',
        account: accountCheck?.account || null,
        url: page.url(),
        accountVerified: accountCheck,
      }, null, 2) }] };
    }

    case 'flow_disconnect': {
      await closeBrowserConnection();
      return { content: [{ type: 'text', text: JSON.stringify({ status: 'disconnected' }) }] };
    }

    case 'flow_status': {
      const status = await handleFlowStatus(args || {});
      return { content: [{ type: 'text', text: JSON.stringify(status, null, 2) }] };
    }

    case 'flow_account_check': {
      const page = getPage();
      const result = await checkAccount(page);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_discover_ui': {
      const result = await handleDiscoverUi(args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_generate_image': {
      const result = await handleGenerateImage(args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_compile_video_prompt': {
      const result = handleCompileVideoPrompt(args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_generate_video': {
      const result = await handleGenerateVideo(args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_download_latest': {
      const result = await handleDownloadLatest(args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_create_character': {
      const result = await handleCreateCharacter(args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_import_character': {
      const result = await handleImportCharacter(args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_open_characters': {
      const result = await handleOpenCharacters(args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_list_mention_options': {
      const result = await handleListMentionOptions(args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_create_scene': {
      const result = await handleCreateScene(args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_open_tools_gallery': {
      const result = await handleOpenToolsGallery(args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_use_grid_architect': {
      const result = await handleUseGridArchitect(args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_use_tool': {
      const result = await handleUseFlowTool(args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    case 'flow_screenshot': {
      const { getPage } = await import('./browser/connect.js');
      const page = getPage();
      const ss = await takeScreenshot(page, args?.name || 'manual');
      return { content: [{ type: 'text', text: JSON.stringify({ screenshot: ss, message: 'Screenshot saved.' }) }] };
    }

    case 'flow_queue_status': {
      const status = { ...jobQueue.getStatus(args?.history_limit ?? 5), tabLock: tabLockSummary() };
      return { content: [{ type: 'text', text: JSON.stringify(status, null, 2) }] };
    }

    case 'flow_queue_reset': {
      jobQueue.reset();
      return { content: [{ type: 'text', text: JSON.stringify({ status: 'success', message: 'Job queue forcefully reset.' }) }] };
    }

    default:
      throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
  }
}

const server = new Server(
  { name: 'google-flow-browser-mcp', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOL_DEFINITIONS,
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    return await handleToolCall(request.params.name, request.params.arguments);
  } catch (error) {
    logger.error('Tool execution error', { tool: request.params.name, error: error.message });
    if (error instanceof McpError) throw error;
    const message = error.message || 'Unknown error';
    const isBlocking = message.includes('MUST') || message.includes('cannot') || message.includes('blocked');
    return {
      content: [{ type: 'text', text: JSON.stringify({
        error: true,
        message,
        code: isBlocking ? 'BLOCKING' : 'ERROR',
        ...(error.code ? { errorCode: error.code } : {}),
        ...(error.details && Object.keys(error.details).length ? { details: error.details } : {}),
        needsManualIntervention: isBlocking,
      }, null, 2) }],
      isError: true,
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
logger.info('Google Flow Browser MCP server running on stdio');
