import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleDownloadLatest, orderMediaTiles, pickLatestMedia } from '../src/tools/download-latest.js';
import { setPage, setContext } from '../src/browser/connect.js';

const PROJECT = 'https://flow.google.com/project/0741e96c-1908-498a-9ebf-cb2d39a734ef';
const IMG = 'https://flow-content.google/image';

afterEach(() => {
  setPage(null);
  setContext(null);
});

// ─── picking the newest media ──────────────────────────────────────────────

const image = (index, key) => ({ index, src: key ? `${IMG}/${key}?Expires=1` : null, ready: !!key, key: key ? `${IMG}/${key}` : null });
const video = (index, key) => ({ index, src: key ? `https://flow.google.com/asb/${key}` : null, videoUrl: null, ready: !!key, key: key ? `https://flow.google.com/asb/${key}` : null });

test('image and video tiles are merged back into page order', () => {
  const merged = orderMediaTiles(['video', 'image', 'image', 'video'], [image(0, 'a'), image(1, 'b')], [video(0, 'v1'), video(1, 'v2')]);
  assert.deepEqual(merged.map((t) => `${t.type}:${t.key.split('/').pop()}`), ['video:v1', 'image:a', 'image:b', 'video:v2']);
});

test('the newest finished media come first; tiles still rendering are skipped', () => {
  const merged = orderMediaTiles(['image', 'video', 'image', 'image'], [image(0, null), image(1, 'b'), image(2, 'c')], [video(0, 'v1')]);
  assert.deepEqual(pickLatestMedia(merged, 1).map((t) => t.key.split('/').pop()), ['v1']);
  assert.deepEqual(pickLatestMedia(merged, 2).map((t) => t.key.split('/').pop()), ['v1', 'b']);
  assert.deepEqual(pickLatestMedia(merged, 10).length, 3);
  assert.deepEqual(pickLatestMedia([], 1), []);
});

// ─── no "urls": the current project's newest media, through the URL path ───

/** page.evaluate that runs the in-page function against a stub document. */
function evaluateWith(document) {
  return async (fn, arg) => {
    const previous = globalThis.document;
    globalThis.document = document;
    try {
      return await fn(arg);
    } finally {
      if (previous === undefined) delete globalThis.document;
      else globalThis.document = previous;
    }
  };
}

function imageTile(src, mediaId = null) {
  const img = { naturalWidth: 512, currentSrc: src, dataset: mediaId ? { mediaId } : {}, getAttribute: (n) => (n === 'src' ? src : null) };
  return { tagName: 'FLOW-IMAGE-TILE', querySelector: (sel) => (sel === 'img[src]' ? img : null) };
}

/** A project grid with the given image tiles, and a record of every navigation. */
function gridPage({ url = PROJECT, images = [] } = {}) {
  const state = { gotos: [], clicks: 0 };
  const document = {
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel === 'flow-image-tile') return images;
      if (sel === 'flow-video-tile') return [];
      if (sel === 'flow-image-tile, flow-video-tile') return images;
      return [];
    },
  };
  const nothing = {
    count: async () => 0,
    isVisible: async () => false,
    filter: () => nothing,
    first: () => nothing,
    click: async () => { state.clicks += 1; },
  };
  return {
    state,
    url: () => url,
    goto: async (to) => { state.gotos.push(to); },
    evaluate: evaluateWith(document),
    locator: () => nothing,
    mouse: { move: async () => {} },
    keyboard: { press: async () => {} },
    waitForTimeout: async () => {},
    screenshot: async () => {},
  };
}

function fakeContext(responses) {
  const requested = [];
  return {
    requested,
    request: {
      get: async (u) => {
        requested.push(u);
        const r = responses[u] || { status: 404 };
        return { ok: () => r.status === 200, status: () => r.status, headers: () => ({}), body: async () => Buffer.from('') };
      },
    },
  };
}

test('with no urls and nothing finished in the project, the call is an error that says to pass urls', async () => {
  const page = gridPage();
  setPage(page);
  setContext(fakeContext({}));
  await assert.rejects(handleDownloadLatest({}), (err) => {
    assert.equal(err.code, 'DOWNLOAD_FAILED');
    assert.match(err.message, /No finished image or video was found in the current Flow project/);
    assert.match(err.message, /Pass the "urls" argument/);
    return true;
  });
  assert.equal(page.state.clicks, 0, 'no page control is clicked');
});

test('with no urls outside a project, the call is an error that says to pass urls', async () => {
  setPage(gridPage({ url: 'https://flow.google.com/' }));
  setContext(fakeContext({}));
  await assert.rejects(handleDownloadLatest({}), (err) => {
    assert.equal(err.code, 'DOWNLOAD_FAILED');
    assert.match(err.message, /not inside a Flow project/);
    assert.match(err.message, /Pass the "urls" argument/);
    return true;
  });
});

test('with no urls the newest image of the project is fetched by URL, like an explicit urls call', async () => {
  const newest = `${IMG}/newest-uuid?Expires=1`;
  setPage(gridPage({ images: [imageTile(newest), imageTile(`${IMG}/older?Expires=1`)] }));
  const context = fakeContext({ [newest]: { status: 403 } });
  setContext(context);
  await assert.rejects(handleDownloadLatest({}), (err) => {
    assert.equal(err.code, 'DOWNLOAD_FAILED');
    assert.match(err.message, /None of the 1 URL\(s\) could be fetched/);
    assert.match(err.message, /newest-uuid/);
    return true;
  });
  assert.deepEqual(context.requested, [newest]);
});

test('an explicit urls call still fetches exactly those URLs', async () => {
  setPage(gridPage());
  const context = fakeContext({});
  setContext(context);
  await assert.rejects(handleDownloadLatest({ urls: ['https://x/a', 'https://x/b'] }), /None of the 2 URL\(s\) could be fetched/);
  assert.deepEqual(context.requested, ['https://x/a', 'https://x/b']);
});

// The grid shows each image as a 512 px webp thumbnail (/asb/<token>=s512-rw,
// seen live 2026-11-06); "=s0" asks the same URL for the full-size original.
const ASB = 'https://flow.google.com/asb/ANqvLOaP5_-0-F655NcfvbIRZ6kSPoteTJgYfcnCvu2o';

test('with no urls the newest image is fetched at full size, never as the grid thumbnail', async () => {
  setPage(gridPage({ images: [imageTile(`${ASB}=s512-rw`, '699945f3-2a6a-4889-ad52-83459abe2622')] }));
  const context = fakeContext({});
  setContext(context);
  await assert.rejects(handleDownloadLatest({}), /None of the 1 URL\(s\) could be fetched/);
  assert.deepEqual(context.requested, [`${ASB}=s0`]);
});

test('a thumbnail URL passed in urls is fetched at full size; other URLs are fetched as given', async () => {
  setPage(gridPage());
  const context = fakeContext({});
  setContext(context);
  const video = 'https://flow.google.com/asb/VIDEOTOKEN=mm,22,15';
  await assert.rejects(handleDownloadLatest({ urls: [`${ASB}=s512-rw`, `${ASB}=w400-h300`, video, `${IMG}/u?Expires=1`] }));
  assert.deepEqual(context.requested, [`${ASB}=s0`, `${ASB}=s0`, video, `${IMG}/u?Expires=1`]);
});
