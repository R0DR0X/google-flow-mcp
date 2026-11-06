import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import {
  projectRootOf,
  toolsUrlOf,
  isNotFoundUrl,
  toolIdOf,
  findTool,
  requireTool,
  chooseGridArchitect,
  planGridArchitect,
  checkToolCost,
} from '../src/flow-tools/tool-rules.js';
import * as safeActions from '../src/browser/safe-actions.js';

const PROJECT = 'https://flow.google.com/project/0741e96c-1908-498a-9ebf-cb2d39a734ef';

// Tool names read off the live es-419 tools page on 2026-11-06.
const TABS = {
  mine: ['Remix of Grid Architect'],
  templates: ['Simple Sketch', 'Image Editor', 'Grid Architect', 'Shot Explorer'],
  community: ['Mondo Sónico', 'Background Remover'],
};

const exists = (p) => !p.includes('missing');

// ─── project and tool URLs ─────────────────────────────────────────────────

test('the tools page is the current project\'s /tools, wherever in the project the tab is', () => {
  for (const url of [PROJECT, `${PROJECT}/`, `${PROJECT}/tools`, `${PROJECT}/tool/d8fde4cc?mode=APP`, `${PROJECT}/character/abc`]) {
    assert.deepEqual(projectRootOf(url), { id: '0741e96c-1908-498a-9ebf-cb2d39a734ef', root: PROJECT }, url);
    assert.equal(toolsUrlOf(url), `${PROJECT}/tools`, url);
  }
});

test('outside a project there is no tools page: a clear error, never a guessed URL', () => {
  for (const url of ['https://flow.google.com/', 'https://flow.google.com/404?tab=GALLERY', 'https://labs.google/fx/tools/flow']) {
    assert.throws(() => toolsUrlOf(url), (err) => {
      assert.equal(err.code, 'FLOW_PAGE_NOT_FOUND');
      assert.match(err.message, /not inside a Flow project/);
      return true;
    }, url);
  }
});

test('Flow\'s 404 page is recognised', () => {
  assert.equal(isNotFoundUrl('https://flow.google.com/404'), true);
  assert.equal(isNotFoundUrl('https://flow.google.com/404?tab=GALLERY'), true);
  assert.equal(isNotFoundUrl(`${PROJECT}/tools`), false);
  assert.equal(isNotFoundUrl(`${PROJECT}/tool/404abc`), false);
});

test('an opened tool is /project/<id>/tool/<toolId> of the same project', () => {
  assert.equal(toolIdOf(`${PROJECT}/tool/d8fde4cc-5a66?fromViewSource=tools`, '0741e96c-1908-498a-9ebf-cb2d39a734ef'), 'd8fde4cc-5a66');
  assert.equal(toolIdOf(`${PROJECT}/tools`, '0741e96c-1908-498a-9ebf-cb2d39a734ef'), null);
  assert.equal(toolIdOf('https://flow.google.com/404', '0741e96c-1908-498a-9ebf-cb2d39a734ef'), null);
  assert.equal(toolIdOf('https://flow.google.com/project/other/tool/x', '0741e96c-1908-498a-9ebf-cb2d39a734ef'), null);
});

// ─── finding a tool by name ────────────────────────────────────────────────

test('a tool is found by its exact name, own tools first, then templates, then community', () => {
  assert.deepEqual(findTool(TABS, 'Grid Architect'), { tab: 'templates', index: 2, name: 'Grid Architect' });
  assert.deepEqual(findTool(TABS, 'Remix of Grid Architect'), { tab: 'mine', index: 0, name: 'Remix of Grid Architect' });
  assert.deepEqual(findTool(TABS, '  Background   Remover '), { tab: 'community', index: 1, name: 'Background Remover' });
  assert.deepEqual(findTool({ ...TABS, mine: ['Image Editor'] }, 'Image Editor'), { tab: 'mine', index: 0, name: 'Image Editor' });
});

test('a name that is not exact matches nothing, and the error names the close ones', () => {
  assert.equal(findTool(TABS, 'grid architect'), null);
  assert.equal(findTool(TABS, 'Grid'), null);
  assert.throws(() => requireTool(TABS, 'grid architect'), (err) => {
    assert.equal(err.code, 'INVALID_PARAMS');
    assert.match(err.message, /Flow has no tool named "grid architect"/);
    assert.match(err.message, /Did you mean: Remix of Grid Architect, Grid Architect\?/);
    return true;
  });
  assert.throws(() => requireTool(TABS, 'Nope'), (err) => {
    assert.equal(err.code, 'INVALID_PARAMS');
    assert.match(err.message, /Your tools: Remix of Grid Architect\. Templates: Simple Sketch, Image Editor, Grid Architect, Shot Explorer\./);
    return true;
  });
  assert.deepEqual(requireTool(TABS, 'Shot Explorer'), { tab: 'templates', index: 3, name: 'Shot Explorer' });
});

test('Grid Architect reuses the account\'s own copy, so no new remix is created on every call', () => {
  assert.deepEqual(chooseGridArchitect(TABS), { tab: 'mine', index: 0, name: 'Remix of Grid Architect', createsTool: false });
  assert.deepEqual(
    chooseGridArchitect({ ...TABS, mine: ['Other', 'Grid Architect', 'Remix of Grid Architect'] }),
    { tab: 'mine', index: 1, name: 'Grid Architect', createsTool: false },
  );
  assert.deepEqual(
    chooseGridArchitect({ ...TABS, mine: [] }),
    { tab: 'templates', index: 2, name: 'Grid Architect', createsTool: true },
  );
  assert.throws(() => chooseGridArchitect({ mine: [], templates: ['Simple Sketch'], community: [] }), (err) => {
    assert.equal(err.code, 'UNKNOWN_UI_CHANGE');
    assert.match(err.message, /no Grid Architect/);
    return true;
  });
});

// ─── Grid Architect request ────────────────────────────────────────────────

test('a theme alone runs Grid Architect in Unified Theme mode and only stages by default', () => {
  const plan = planGridArchitect({ theme_prompt: '  pastel product shots  ' }, exists);
  assert.deepEqual(plan, {
    mode: 'unified',
    theme: 'pastel product shots',
    shots: [],
    shotBoxes: null,
    engine: null,
    ratio: null,
    visualLogic: null,
    references: [],
    autoConfirm: false,
  });
  assert.equal(planGridArchitect({ theme_prompt: 't', auto_confirm: 'true' }, exists).autoConfirm, false);
  assert.equal(planGridArchitect({ theme_prompt: 't', auto_confirm: true }, exists).autoConfirm, true);
});

test('shot prompts switch to Sequence mode, each shot carrying the theme, and pick the grid size', () => {
  const plan = planGridArchitect({
    theme_prompt: 'pastel product shots',
    shot_prompts: ['mug on a table', 'mug in a hand'],
    engine: 'Nano Banana Pro',
    ratio: '9:16',
    visual_logic: 'Cinematic Movie',
    references: ['/tmp/ref.png'],
  }, exists);
  assert.equal(plan.mode, 'sequence');
  assert.deepEqual(plan.shots, ['pastel product shots. mug on a table', 'pastel product shots. mug in a hand']);
  assert.equal(plan.shotBoxes, 4);
  assert.equal(plan.engine, 'Nano Banana Pro');
  assert.equal(plan.ratio, '9:16');
  assert.equal(plan.visualLogic, 'Cinematic Movie');
  assert.deepEqual(plan.references, [path.resolve('/tmp/ref.png')]);
  assert.equal(planGridArchitect({ theme_prompt: 't', shot_prompts: Array(5).fill('s') }, exists).shotBoxes, 9);
  assert.equal(planGridArchitect({ theme_prompt: 't', shot_prompts: Array(9).fill('s') }, exists).shotBoxes, 9);
});

test('a bad Grid Architect request fails before Flow is touched', () => {
  const cases = [
    [{}, /theme_prompt is required/],
    [{ theme_prompt: '   ' }, /theme_prompt is required/],
    [{ theme_prompt: 't', shot_prompts: 'one' }, /shot_prompts must be an array of non-empty strings/],
    [{ theme_prompt: 't', shot_prompts: ['ok', ''] }, /shot_prompts must be an array of non-empty strings/],
    [{ theme_prompt: 't', shot_prompts: Array(10).fill('s') }, /at most 9 shot prompts/],
    [{ theme_prompt: 't', ratio: '21:9' }, /ratio must be one of 1:1, 16:9, 9:16, 4:3, 3:4/],
    [{ theme_prompt: 't', engine: 'Veo 3.1 - Fast' }, /engine must be an image model/],
    [{ theme_prompt: 't', references: ['/tmp/missing.png'] }, /Reference image\(s\) not found/],
  ];
  for (const [args, message] of cases) {
    assert.throws(() => planGridArchitect(args, exists), (err) => {
      assert.equal(err.code, 'INVALID_PARAMS');
      assert.match(err.message, message);
      return true;
    }, JSON.stringify(args));
  }
});

// ─── cost check before a tool's Generate ───────────────────────────────────

test('a tool run is free only on an image engine with no credit cost shown', () => {
  const footer = 'Google Flow puede cometer errores. Esta herramienta puede consumir créditos';
  assert.deepEqual(checkToolCost({ engine: 'Nano Banana 2', texts: [footer] }), { free: true, credits: null, reason: null });
  assert.deepEqual(checkToolCost({ engine: 'Nano Banana Pro', texts: ['La generación usará 0 créditos'] }), { free: true, credits: 0, reason: null });

  const paid = checkToolCost({ engine: 'Nano Banana 2', texts: [footer, 'La generación usará 5 créditos'] });
  assert.equal(paid.free, false);
  assert.equal(paid.credits, 5);
  assert.match(paid.reason, /5 credits/);

  for (const engine of ['Veo 3.1 - Fast', 'Omni Flash', '', null]) {
    const result = checkToolCost({ engine, texts: [] });
    assert.equal(result.free, false, String(engine));
    assert.match(result.reason, /not an image model/, String(engine));
  }
});

// ─── dead code ─────────────────────────────────────────────────────────────

test('safe-actions keeps only the helper that still has callers', () => {
  assert.deepEqual(Object.keys(safeActions).sort(), ['detectPageElements']);
});
