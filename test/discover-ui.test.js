import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  DISCOVER_PAGES,
  DISCOVERED_SELECTORS_PATH,
  pageKeyOf,
  resolveDiscoverTarget,
  saveDiscovered,
} from '../src/tools/discover-ui.js';

const REPO = path.resolve(import.meta.dirname, '..');
const TRACKED_MAP = path.join(REPO, 'config', 'selectors.map.json');
const ORIGIN = 'https://flow.google.com';
const ROOT = `${ORIGIN}/project/0741e96c-1908-498a-9ebf-cb2d39a734ef`;

test('every discoverable page resolves to a URL of today\'s Flow, never a dead labs.google route', () => {
  const expected = {
    main: { url: `${ORIGIN}/`, needsProject: false },
    image: { url: ROOT, needsProject: true },
    video: { url: ROOT, needsProject: true },
    characters: { url: ROOT, needsProject: true, sidebar: 'Characters' },
    scenes: { url: ROOT, needsProject: true, sidebar: 'Scenes' },
    images: { url: ROOT, needsProject: true, sidebar: 'Images' },
    'all-media': { url: ROOT, needsProject: true, sidebar: 'All Media' },
    toolsGallery: { url: `${ROOT}/tools`, needsProject: true },
    gridArchitect: { url: `${ROOT}/tools`, needsProject: true, tool: 'grid-architect' },
  };
  assert.deepEqual([...DISCOVER_PAGES].sort(), Object.keys(expected).sort());
  for (const [key, target] of Object.entries(expected)) {
    const got = resolveDiscoverTarget(key, { origin: ORIGIN, projectRoot: ROOT });
    assert.deepEqual(got, target, key);
    assert.doesNotMatch(got.url, /labs\.google|\/characters\b|\/404|tab=GALLERY/, key);
  }
});

test('page names accept the documented aliases', () => {
  assert.equal(pageKeyOf('tools-gallery'), 'toolsGallery');
  assert.equal(pageKeyOf('Tools Gallery'), 'toolsGallery');
  assert.equal(pageKeyOf('grid-architect'), 'gridArchitect');
  assert.equal(pageKeyOf('image-generation'), 'image');
  assert.equal(pageKeyOf('video-generation'), 'video');
  assert.equal(pageKeyOf(undefined), 'main');
  assert.equal(pageKeyOf(' Scenes '), 'scenes');
});

test('an unknown page is an error listing the valid ones, not a silent trip to Flow home', () => {
  assert.throws(() => resolveDiscoverTarget(pageKeyOf('settings'), { origin: ORIGIN, projectRoot: ROOT }), (err) => {
    assert.equal(err.code, 'INVALID_PARAMS');
    assert.match(err.message, /Unknown page "settings"/);
    assert.match(err.message, /main, image-generation, video-generation, characters, scenes, images, all-media, tools-gallery, grid-architect/);
    return true;
  });
});

test('discoveries go to a gitignored runtime file, never to the tracked selectors map', () => {
  assert.equal(DISCOVERED_SELECTORS_PATH, path.join(REPO, 'config', 'selectors.discovered.json'));
  assert.notEqual(DISCOVERED_SELECTORS_PATH, TRACKED_MAP);
  const ignored = fs.readFileSync(path.join(REPO, '.gitignore'), 'utf-8').split('\n').map((l) => l.trim());
  assert.ok(ignored.includes('config/selectors.discovered.json'), '.gitignore lists config/selectors.discovered.json');
});

test('saving a discovery merges it into the runtime file and leaves the tracked map untouched', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-discover-'));
  const trackedBefore = fs.readFileSync(TRACKED_MAP);
  try {
    const file = path.join(dir, 'selectors.discovered.json');
    saveDiscovered('toolsGallery', { url: `${ROOT}/tools`, selectors: { buttons: [] } }, file);
    saveDiscovered('main', { url: `${ORIGIN}/`, selectors: { buttons: [{ text: 'x' }] } }, file);
    const saved = JSON.parse(fs.readFileSync(file, 'utf-8'));
    assert.deepEqual(Object.keys(saved.pages).sort(), ['main', 'toolsGallery']);
    assert.equal(saved.pages.toolsGallery.url, `${ROOT}/tools`);
    assert.match(saved._lastUpdated, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual(fs.readFileSync(TRACKED_MAP), trackedBefore);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
