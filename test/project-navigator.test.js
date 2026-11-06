import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decideProjectAction,
  findCampaignProject,
  rememberProject,
  isProjectTitleInput,
  typeIntoFocusedTitle,
  renameCurrentProject,
  navigateToSidebar,
  waitForProjectGrid,
} from '../src/navigation/project-navigator.js';
import { setPage } from '../src/browser/connect.js';

const A = 'https://flow.google.com/project/aaaaaaaa-0000-0000-0000-000000000000';
const B = 'https://flow.google.com/project/bbbbbbbb-0000-0000-0000-000000000000';
const HOME = 'https://flow.google.com/';

const entry = (url, extra = {}) => ({
  id: `proj_${url.slice(-4)}`,
  url,
  name: 'Project 11/6/2026',
  created_at: '2026-11-06T18:00:00.000Z',
  last_used: '2026-11-06T18:00:00.000Z',
  tasks: [],
  ...extra,
});

// ─── campaign persistence ───────────────────────────────────────────────────

test('a project created for a campaign is stored with that campaign', () => {
  const store = { projects: [] };
  const saved = rememberProject(store, { url: A, name: 'Spring', campaign: 'flow-repair', now: new Date('2026-11-06T19:00:00Z') });
  assert.equal(store.projects.length, 1);
  assert.equal(saved.campaign, 'flow-repair');
  assert.equal(saved.url, A);
  assert.equal(saved.name, 'Spring');
  assert.equal(findCampaignProject(store.projects, 'flow-repair'), saved);
});

test('remembering a known project updates it instead of duplicating it', () => {
  const store = { projects: [entry(A)] };
  rememberProject(store, { url: `${A}?x=1`, campaign: 'flow-repair', now: new Date('2026-11-06T19:00:00Z') });
  assert.equal(store.projects.length, 1);
  assert.equal(store.projects[0].campaign, 'flow-repair');
  assert.equal(store.projects[0].last_used, '2026-11-06T19:00:00.000Z');
});

test('campaign lookup is case-insensitive and picks the most recently used match', () => {
  const projects = [
    entry(A, { campaign: 'Flow-Repair', last_used: '2026-11-06T18:00:00.000Z' }),
    entry(B, { campaign: 'flow-repair', last_used: '2026-11-06T19:00:00.000Z' }),
    entry(HOME + 'project/cccc', {}),
  ];
  assert.equal(findCampaignProject(projects, 'FLOW-REPAIR').url, B);
  assert.equal(findCampaignProject(projects, 'other'), null);
  assert.equal(findCampaignProject(projects, undefined), null);
});

// ─── which project a call uses ──────────────────────────────────────────────

test('no project hints and the tab already in a project: reuse it as is', () => {
  const d = decideProjectAction({ currentUrl: `${A}/character/x`, projects: [] });
  assert.equal(d.action, 'reuse-current');
  assert.equal(d.projectId, 'aaaaaaaa-0000-0000-0000-000000000000');
  assert.equal(d.rename, false);
});

test('no project hints on Flow home: reopen this session\'s project, else create one', () => {
  const resumed = decideProjectAction({ currentUrl: HOME, sessionProjectId: 'bbbbbbbb-0000-0000-0000-000000000000', projects: [] });
  assert.equal(resumed.action, 'open');
  assert.equal(resumed.url, B);

  assert.equal(decideProjectAction({ currentUrl: HOME, projects: [] }).action, 'create');
});

test('a stored campaign reopens its project from anywhere', () => {
  const projects = [entry(B, { campaign: 'flow-repair' })];
  const fromOther = decideProjectAction({ currentUrl: A, campaign: 'flow-repair', projects });
  assert.equal(fromOther.action, 'open');
  assert.equal(fromOther.url, B);
  assert.equal(fromOther.entry, projects[0]);

  const already = decideProjectAction({ currentUrl: B, campaign: 'flow-repair', projects });
  assert.equal(already.action, 'reuse-current');
  assert.equal(already.entry, projects[0]);
});

test('an unknown campaign creates a project instead of adopting the current one', () => {
  const d = decideProjectAction({ currentUrl: A, campaign: 'flow-repair', projects: [entry(A)] });
  assert.equal(d.action, 'create');
});

test('a project_name with no campaign matches a stored project by name, else creates one', () => {
  const projects = [entry(B, { name: 'Summer Mugs' })];
  const named = decideProjectAction({ currentUrl: A, name: 'summer mugs', projects });
  assert.equal(named.action, 'open');
  assert.equal(named.url, B);

  const fresh = decideProjectAction({ currentUrl: A, name: 'Winter', projects });
  assert.equal(fresh.action, 'create');
});

test('only a project this session owns by campaign or name may be renamed', () => {
  const projects = [entry(B, { campaign: 'flow-repair', name: 'Old' })];
  assert.equal(decideProjectAction({ currentUrl: B, campaign: 'flow-repair', name: 'New', projects }).rename, true);
  assert.equal(decideProjectAction({ currentUrl: B, campaign: 'flow-repair', projects }).rename, false);
  assert.equal(decideProjectAction({ currentUrl: A, projects }).rename, false);
});

test('forceNew always creates', () => {
  const d = decideProjectAction({ currentUrl: A, forceNew: true, campaign: 'x', projects: [entry(A, { campaign: 'x' })] });
  assert.equal(d.action, 'create');
});

// ─── rename focus guard ─────────────────────────────────────────────────────

const TITLE = { tag: 'INPUT', type: 'text', className: 'editable-text-input', inEditableText: true, contentEditable: false, role: null };
const PROMPT = { tag: 'DIV', type: null, className: 'ProseMirror', inEditableText: false, contentEditable: true, role: 'textbox' };
const SEARCH = { tag: 'INPUT', type: 'text', className: 'search-input', inEditableText: false, contentEditable: false, role: null };

test('only the project title input counts as the rename field', () => {
  assert.equal(isProjectTitleInput(TITLE), true);
  assert.equal(isProjectTitleInput({ ...TITLE, className: '' }), true);
  assert.equal(isProjectTitleInput({ ...TITLE, inEditableText: false }), true);
  assert.equal(isProjectTitleInput(PROMPT), false);
  assert.equal(isProjectTitleInput(SEARCH), false);
  assert.equal(isProjectTitleInput({ tag: 'BODY' }), false);
  assert.equal(isProjectTitleInput(null), false);
});

function fakeRenamePage(focusSequence) {
  const keys = [];
  const clicks = [];
  let i = 0;
  const locator = (sel) => ({
    first() { return this; },
    isVisible: async () => true,
    click: async () => { clicks.push(sel); },
  });
  return {
    keys,
    clicks,
    url: () => A,
    locator,
    keyboard: {
      press: async (k) => { keys.push(['press', k]); },
      type: async (text) => { keys.push(['type', text]); },
    },
    evaluate: async () => focusSequence[Math.min(i++, focusSequence.length - 1)],
    waitForTimeout: async () => {},
    screenshot: async () => { throw new Error('no screenshots in unit tests'); },
  };
}

test('typing a name goes only into a focused title input, and Enter only while it is still focused', async () => {
  const page = fakeRenamePage([TITLE, TITLE]);
  assert.equal(await typeIntoFocusedTitle(page, 'Spring'), true);
  assert.deepEqual(page.keys, [['press', 'Control+a'], ['type', 'Spring'], ['press', 'Enter']]);
});

test('a project name with line breaks never types an Enter', async () => {
  const page = fakeRenamePage([TITLE, TITLE]);
  assert.equal(await typeIntoFocusedTitle(page, '  Spring\nLaunch\r\n\tTeaser \n'), true);
  // The one Enter is the commit after typing; the name itself carries none.
  assert.deepEqual(page.keys, [['press', 'Control+a'], ['type', 'Spring Launch Teaser'], ['press', 'Enter']]);
});

test('a project name made only of line breaks types nothing and renames nothing', async () => {
  const page = fakeRenamePage([TITLE, TITLE]);
  assert.equal(await renameCurrentProject(page, '\n\r\n '), false);
  assert.deepEqual(page.keys, []);
});

test('nothing is typed when focus is in the prompt editor', async () => {
  const page = fakeRenamePage([PROMPT]);
  assert.equal(await typeIntoFocusedTitle(page, 'Spring'), false);
  assert.deepEqual(page.keys, []);
});

test('Enter is never pressed if focus left the title input while typing', async () => {
  const page = fakeRenamePage([TITLE, PROMPT]);
  assert.equal(await typeIntoFocusedTitle(page, 'Spring'), false);
  assert.equal(page.keys.some(([kind, k]) => kind === 'press' && k === 'Enter'), false);
});

test('renaming with an unverifiable rename input skips the rename without typing or Enter', async () => {
  const page = fakeRenamePage([PROMPT]);
  assert.equal(await renameCurrentProject(page, 'Spring'), false);
  assert.equal(page.keys.some(([kind]) => kind === 'type'), false);
  assert.equal(page.keys.some(([kind, k]) => kind === 'press' && k === 'Enter'), false);
});

test('a rename that hits a page error reports false instead of throwing', async () => {
  const page = fakeRenamePage([TITLE]);
  page.locator = () => { throw new Error('page crashed'); };
  page.evaluate = async () => { throw new Error('page crashed'); };
  assert.equal(await renameCurrentProject(page, 'Spring'), false);
});

// ─── sidebar and grid loading ───────────────────────────────────────────────

/**
 * A project page whose controls appear only after `readyAfter` visibility
 * checks, like the grid while Flow still shows "Cargando...". `visible`
 * decides which selectors exist once loaded.
 */
function loadingPage({ readyAfter = 0, visible = () => true } = {}) {
  const state = { checks: 0, clicks: [], waited: 0 };
  const page = {
    state,
    url: () => A,
    locator: (sel) => ({
      first() { return this; },
      isVisible: async () => {
        state.checks += 1;
        return state.checks > readyAfter && visible(sel);
      },
      waitFor: async ({ timeout }) => {
        if (state.checks++ >= readyAfter && visible(sel)) return;
        throw new Error(`timeout ${timeout}`);
      },
      click: async () => { state.clicks.push(sel); },
    }),
    evaluate: async () => ({ buttons: [], inputs: [], links: [], dropdowns: [], headings: [], labels: [] }),
    waitForTimeout: async (ms) => { state.waited += ms; },
    waitForLoadState: async () => {},
    screenshot: async () => { throw new Error('no screenshots in unit tests'); },
  };
  setPage(page);
  return page;
}

test('the sidebar lookup keeps trying while the project grid is still loading', async () => {
  const page = loadingPage({ readyAfter: 60, visible: (sel) => sel.includes('Escenas') });
  assert.equal(await navigateToSidebar(page, 'Scenes', { timeoutMs: 20_000 }), true);
  assert.equal(page.state.clicks.length, 1);
  assert.match(page.state.clicks[0], /Escenas/);
});

test('the sidebar lookup gives up after its time bound', async () => {
  const page = loadingPage({ visible: () => false });
  const started = Date.now();
  assert.equal(await navigateToSidebar(page, 'Scenes', { timeoutMs: 300 }), false);
  assert.ok(Date.now() - started < 5_000, 'bounded');
  assert.deepEqual(page.state.clicks, []);
});

test('the all-media filter is found by its es-419 label', async () => {
  const page = loadingPage({ visible: (sel) => sel.includes('Todos los elementos multimedia') && sel.startsWith('button') });
  assert.equal(await navigateToSidebar(page, 'All Media', { timeoutMs: 1_000 }), true);
  assert.match(page.state.clicks[0], /Todos los elementos multimedia/);
});

test('the project grid counts as loaded only once its editor or sidebar shows', async () => {
  const ready = loadingPage({ readyAfter: 2 });
  assert.equal(await waitForProjectGrid(ready, { timeoutMs: 5_000, pollMs: 10 }), true);
  assert.ok(ready.state.checks > 2, 'it waited past the loading state');

  const stuck = loadingPage({ visible: () => false });
  assert.equal(await waitForProjectGrid(stuck, { timeoutMs: 200, pollMs: 10 }), false);
});
