import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_VIDEO_MODEL,
  DEFAULT_VIDEO_DURATION,
  normalizeDuration,
  resolveVideoModel,
  normalizeVideoRatio,
  normalizeQuantity,
  normalizeReferenceImages,
  sanitizePromptText,
} from '../src/video/video-params.js';
import {
  parseSettingsChip,
  checkStagedSettings,
  matchModelOption,
  modelCandidates,
  mediaKey,
  pickNewVideos,
  detectLimitMessage,
  detectGenerationFailure,
  newTextLines,
  parseCreditEstimate,
  buildCompletedResult,
  videoWaitMs,
} from '../src/video/video-state.js';
import { readVideoTiles, acceptBlockingDialogs, attachReferenceImages, findAssetRow } from '../src/video/flow-video-ui.js';
import { clickGenerateAndCollect } from '../src/tools/generate-video.js';
import { jobQueue } from '../src/queue/job-queue.js';

const DURATIONS = ['4s', '6s', '8s', '10s'];
const MODELS = {
  'Omni Flash': 'omni-flash',
  'Veo 3.1 - Lite': 'veo-3.1-lite',
  'Veo 3.1 - Fast': 'veo-3.1-fast',
  'Veo 3.1 - Quality': 'veo-3.1-quality',
};

// ─── duration ───────────────────────────────────────────────────────────────

test('duration accepts a number, a bare string and an "s" string alike', () => {
  assert.equal(normalizeDuration(8, DURATIONS), '8s');
  assert.equal(normalizeDuration('8', DURATIONS), '8s');
  assert.equal(normalizeDuration('8s', DURATIONS), '8s');
  assert.equal(normalizeDuration(' 8 S ', DURATIONS), '8s');
  assert.equal(normalizeDuration(10, DURATIONS), '10s');
});

test('a missing duration falls back to the default, which is itself allowed', () => {
  assert.equal(normalizeDuration(undefined, DURATIONS), DEFAULT_VIDEO_DURATION);
  assert.equal(normalizeDuration(null, DURATIONS), DEFAULT_VIDEO_DURATION);
  assert.ok(DURATIONS.includes(DEFAULT_VIDEO_DURATION));
});

test('an unsupported duration is an error naming the allowed values', () => {
  for (const bad of [5, '5', '5s', 7.5, 'eight', '', 0, -8]) {
    assert.throws(
      () => normalizeDuration(bad, DURATIONS),
      (err) => {
        assert.equal(err.code, 'INVALID_PARAMS');
        assert.match(err.message, /4s, 6s, 8s, 10s/);
        assert.deepEqual(err.details.allowed, DURATIONS);
        return true;
      },
      `expected ${JSON.stringify(bad)} to be rejected`,
    );
  }
});

// ─── model ──────────────────────────────────────────────────────────────────

test('the default video model is Omni Flash', () => {
  assert.equal(DEFAULT_VIDEO_MODEL, 'Omni Flash');
  assert.equal(resolveVideoModel(undefined, MODELS), 'Omni Flash');
  assert.equal(resolveVideoModel('auto', MODELS), 'Omni Flash');
});

test('the existing model aliases still resolve', () => {
  assert.equal(resolveVideoModel('quality', MODELS), 'Veo 3.1 - Quality');
  assert.equal(resolveVideoModel('premium', MODELS), 'Veo 3.1 - Quality');
  assert.equal(resolveVideoModel('fast', MODELS), 'Veo 3.1 - Fast');
  assert.equal(resolveVideoModel('speed', MODELS), 'Veo 3.1 - Fast');
  assert.equal(resolveVideoModel('lite', MODELS), 'Veo 3.1 - Lite');
  assert.equal(resolveVideoModel('test', MODELS), 'Veo 3.1 - Lite');
  assert.equal(resolveVideoModel('flash', MODELS), 'Omni Flash');
  assert.equal(resolveVideoModel('simple', MODELS), 'Omni Flash');
  assert.equal(resolveVideoModel('Veo 3.1 - Fast', MODELS), 'Veo 3.1 - Fast');
});

test('a specific Omni Flash version shown in the Flow menu is accepted as is', () => {
  assert.equal(resolveVideoModel('Omni 1.2 Flash', MODELS), 'Omni 1.2 Flash');
});

test('an unknown model is an error naming the available ones', () => {
  assert.throws(
    () => resolveVideoModel('Veo 2', MODELS),
    (err) => {
      assert.equal(err.code, 'MODEL_NOT_AVAILABLE');
      assert.match(err.message, /Omni Flash, Veo 3\.1 - Lite, Veo 3\.1 - Fast, Veo 3\.1 - Quality/);
      return true;
    },
  );
});

// ─── ratio / quantity ──────────────────────────────────────────────────────

test('ratio is validated against the configured video ratios', () => {
  assert.equal(normalizeVideoRatio(undefined, ['9:16', '16:9']), '16:9');
  assert.equal(normalizeVideoRatio('9:16', ['9:16', '16:9']), '9:16');
  assert.throws(
    () => normalizeVideoRatio('1:1', ['9:16', '16:9']),
    (err) => err.code === 'RATIO_NOT_AVAILABLE' && /9:16, 16:9/.test(err.message),
  );
});

test('quantity is clamped to 1..4 as before', () => {
  assert.equal(normalizeQuantity(undefined), 1);
  assert.equal(normalizeQuantity(0), 1);
  assert.equal(normalizeQuantity(3), 3);
  assert.equal(normalizeQuantity(9), 4);
});

// ─── reference images ──────────────────────────────────────────────────────

test('reference images resolve to absolute paths and must exist', () => {
  const exists = (p) => p.endsWith('ok.png');
  assert.deepEqual(normalizeReferenceImages(undefined, exists), []);
  assert.deepEqual(normalizeReferenceImages(['/tmp/ok.png'], exists), ['/tmp/ok.png']);
  assert.throws(
    () => normalizeReferenceImages(['/tmp/ok.png', '/tmp/missing.png'], exists),
    (err) => err.code === 'INVALID_PARAMS' && /\/tmp\/missing\.png/.test(err.message),
  );
  assert.throws(
    () => normalizeReferenceImages('/tmp/ok.png', exists),
    (err) => err.code === 'INVALID_PARAMS',
  );
});

// ─── prompt text ───────────────────────────────────────────────────────────

test('prompt text never carries a line break, because Enter submits in Flow', () => {
  const out = sanitizePromptText('[00:00-00:02] Medium shot.\n[00:02-00:04] Close-up.\r\nSFX: rain');
  assert.doesNotMatch(out, /[\r\n]/);
  assert.equal(out, '[00:00-00:02] Medium shot. [00:02-00:04] Close-up. SFX: rain');
});

// ─── settings chip ─────────────────────────────────────────────────────────

test('the settings chip is parsed into mode, resolution, duration, ratio and quantity', () => {
  assert.deepEqual(parseSettingsChip('Video · 720p · 8 s crop_16_9 x1'), {
    mode: 'video', resolution: '720p', duration: '8s', ratio: '16:9', quantity: 1,
  });
  assert.deepEqual(parseSettingsChip(' Video · 8\u00a0s crop_9_16 x2 '), {
    mode: 'video', resolution: null, duration: '8s', ratio: '9:16', quantity: 2,
  });
  assert.equal(parseSettingsChip('Imagen · crop_16_9 x1').mode, 'image');
  assert.equal(parseSettingsChip('').mode, null);
});

test('staged settings that differ from the request are listed', () => {
  const chip = parseSettingsChip('Video · 8 s crop_16_9 x1');
  assert.deepEqual(checkStagedSettings({ ratio: '16:9', duration: '8s', quantity: 1 }, chip), []);
  const problems = checkStagedSettings({ ratio: '9:16', duration: '6s', quantity: 1 }, chip);
  assert.equal(problems.length, 2);
  assert.match(problems.join(' '), /ratio.*9:16.*16:9/);
  assert.match(problems.join(' '), /duration.*6s.*8s/);
  assert.match(checkStagedSettings({ ratio: '16:9', duration: '8s', quantity: 1 },
    parseSettingsChip('Imagen · crop_16_9 x1')).join(' '), /mode/);
});

// ─── model menu ────────────────────────────────────────────────────────────

test('model menu options are matched with the icon ligature stripped', () => {
  const options = ['volume_upOmni 1.2 Flash', 'volume_upOmni 1.1 Flash', 'volume_upVeo 3.1 - Lite',
    'volume_upVeo 3.1 - Fast', 'volume_upVeo 3.1 - Quality'];
  assert.equal(matchModelOption('Veo 3.1 - Lite', options), 'volume_upVeo 3.1 - Lite');
  assert.equal(matchModelOption('Omni 1.1 Flash', options), 'volume_upOmni 1.1 Flash');
  // The family name picks the first (newest) listed version.
  assert.equal(matchModelOption('Omni Flash', options), 'volume_upOmni 1.2 Flash');
  assert.equal(matchModelOption('Veo 2', options), null);
});

test('the Omni Flash family yields every listed version, newest first', () => {
  const options = ['volume_upOmni 1.2 Flash', 'volume_upOmni 1.1 Flash', 'volume_upVeo 3.1 - Lite'];
  assert.deepEqual(modelCandidates('Omni Flash', options),
    ['volume_upOmni 1.2 Flash', 'volume_upOmni 1.1 Flash']);
  // A pinned version or a Veo model is one candidate only.
  assert.deepEqual(modelCandidates('Omni 1.1 Flash', options), ['volume_upOmni 1.1 Flash']);
  assert.deepEqual(modelCandidates('Veo 3.1 - Lite', options), ['volume_upVeo 3.1 - Lite']);
  assert.deepEqual(modelCandidates('Veo 2', options), []);
});

// ─── new video detection ───────────────────────────────────────────────────

test('media keys ignore the size/format suffix and the query string', () => {
  const base = 'https://flow.google.com/asb/ANqvLOapb5FT_x-y';
  assert.equal(mediaKey(base), base);
  assert.equal(mediaKey(`${base}=mm,22,15`), base);
  assert.equal(mediaKey(`${base}=s1600-rw`), base);
  assert.equal(mediaKey('https://flow-content.google/image/abc?Expires=1&Signature=x'),
    'https://flow-content.google/image/abc');
  assert.equal(mediaKey(''), null);
});

test('videos that existed before the click are never reported as new', () => {
  const before = new Set(['https://flow.google.com/asb/OLD1', 'https://flow.google.com/asb/OLD2']);
  const tiles = [
    { key: null, videoUrl: null },
    { key: 'https://flow.google.com/asb/NEW1', videoUrl: 'https://flow.google.com/asb/NEW1=mm,22,15' },
    { key: 'https://flow.google.com/asb/OLD1', videoUrl: 'https://flow.google.com/asb/OLD1=mm,22,15' },
    { key: 'https://flow.google.com/asb/NEW2', videoUrl: null },
  ];
  assert.deepEqual(pickNewVideos(before, tiles, 1).map((t) => t.key), ['https://flow.google.com/asb/NEW1']);
  assert.deepEqual(pickNewVideos(before, tiles, 4).map((t) => t.key),
    ['https://flow.google.com/asb/NEW1', 'https://flow.google.com/asb/NEW2']);
  assert.deepEqual(pickNewVideos(before, [tiles[2]], 1), []);
});

test('only lines that appeared after the click are considered', () => {
  assert.deepEqual(newTextLines('a\nb\nc', 'a\nb\nc\nd\n\n  e  '), ['d', 'e']);
  assert.deepEqual(newTextLines('a', 'a'), []);
});

test('quota and limit messages are recognised in English and Spanish', () => {
  assert.ok(detectLimitMessage(['Alcanzaste el límite diario de generaciones']));
  assert.ok(detectLimitMessage(['You have reached your daily limit']));
  assert.ok(detectLimitMessage(['No tienes suficientes créditos']));
  assert.ok(detectLimitMessage(['Not enough credits to generate']));
  assert.equal(detectLimitMessage(['La generación usará 12 créditos', 'Video · 720p · 8 s']), null);
});

test('a failed generation is recognised, a failed thumbnail load is not', () => {
  assert.ok(detectGenerationFailure(['No se pudo generar el video']));
  assert.ok(detectGenerationFailure(["We couldn't generate this video"]));
  assert.equal(detectGenerationFailure(['No se pudo cargar el video']), null);
});

test('the credit estimate is read off the settings panel', () => {
  assert.equal(parseCreditEstimate('x1 x2\nLa generación usará 12 créditos'), 12);
  assert.equal(parseCreditEstimate('This generation will use 10 credits'), 10);
  assert.equal(parseCreditEstimate('nothing here'), null);
});

// ─── result shaping ───────────────────────────────────────────────────────

test('a completed result carries urls, files and no download error', () => {
  const r = buildCompletedResult({
    jobId: 'j1', model: 'Omni Flash', ratio: '9:16', duration: '8s', quantity: 1,
    prompt: 'p', videoUrls: ['u1'], files: ['/d/flow-1.mp4'], downloadError: null,
    projectUrl: 'https://flow.google.com/project/x',
  });
  assert.equal(r.status, 'completed');
  assert.equal(r.model_used, 'Omni Flash');
  assert.equal(r.ratio, '9:16');
  assert.equal(r.duration, '8s');
  assert.deepEqual(r.video_urls, ['u1']);
  assert.deepEqual(r.files, ['/d/flow-1.mp4']);
  assert.equal(r.download_error, null);
  assert.equal(r.credits_consumed, true);
  assert.match(r.message, /Saved to disk: \/d\/flow-1\.mp4/);
});

test('a failed download is reported, not hidden behind a successful generation', () => {
  const r = buildCompletedResult({
    jobId: 'j1', model: 'Omni Flash', ratio: '16:9', duration: '8s', quantity: 1,
    prompt: 'p', videoUrls: ['u1'], files: [], downloadError: 'HTTP 403',
    projectUrl: 'https://flow.google.com/project/x',
  });
  assert.equal(r.status, 'completed');
  assert.deepEqual(r.video_urls, ['u1']);
  assert.deepEqual(r.files, []);
  assert.equal(r.download_error, 'HTTP 403');
  assert.match(r.message, /NOT saved to disk \(HTTP 403\)/);
});

test('the video wait leaves the queue a margin, so the job is not reaped mid-poll', () => {
  assert.equal(videoWaitMs(600000), 510000);
  assert.equal(videoWaitMs(300000), 210000);
});

// ─── fake Flow page ────────────────────────────────────────────────────────

/** A flow-video-tile as readVideoTiles' in-page function sees it. */
function videoTile({ thumb = null, video = null, pending = false, loaded = true } = {}) {
  const img = thumb && {
    naturalWidth: loaded ? 640 : 0,
    currentSrc: thumb,
    getAttribute: (name) => (name === 'src' ? thumb : null),
  };
  const vid = video && { currentSrc: video, getAttribute: (name) => (name === 'src' ? video : null) };
  const parts = { video: vid, img, 'img[src]': img, 'flow-pending-tile': pending ? {} : null };
  return { querySelector: (sel) => parts[sel] ?? null };
}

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

/**
 * Just enough of a Playwright page for the paid path: the Generate button,
 * the grid's video tiles, and dialogs that stay open until clicked away.
 * Tiles and dialogs appear once Generate is clicked (or from the start with
 * `started`). Waits advance the mocked clock instead of sleeping.
 */
function fakeFlowPage({ tiles = [], dialogs = [], hoverError = null, started = false } = {}) {
  const state = { generateClicks: 0, dialogClicks: [], hovers: 0 };
  const live = () => started || state.generateClicks > 0;
  const document = {
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === 'flow-video-tile' && live() ? tiles : []),
  };
  const dialog = (d) => ({
    isVisible: async () => true,
    innerText: async () => d.text,
    locator: (sel) => (sel === 'button'
      ? {
        allTextContents: async () => d.buttons,
        nth: (i) => ({ click: async () => { state.dialogClicks.push(`${d.text} -> ${d.buttons[i]}`); } }),
      }
      : { count: async () => 0 }),
  });
  const page = {
    state,
    url: () => 'https://flow.google.com/project/test-project',
    evaluate: evaluateWith(document),
    waitForTimeout: async (ms) => { mock.timers.tick(ms); },
    screenshot: async () => {},
    locator(sel) {
      if (sel === 'flow-base-prompt-box button') {
        const button = {
          filter: () => button,
          first: () => button,
          isVisible: async () => true,
          isDisabled: async () => false,
          click: async () => { state.generateClicks += 1; },
        };
        return button;
      }
      if (sel === 'flow-video-tile') {
        return {
          nth: () => ({
            hover: async () => {
              state.hovers += 1;
              if (hoverError) throw hoverError;
            },
          }),
        };
      }
      if (sel.includes('[role="dialog"]')) {
        const open = () => (live() ? dialogs : []);
        return { count: async () => open().length, nth: (i) => dialog(open()[i]) };
      }
      // "button:visible": no agent "Accept?" control in these runs.
      return { allTextContents: async () => [], nth: () => ({ click: async () => {} }) };
    },
  };
  return page;
}

async function runPaid(page, request = {}, deps = {}) {
  const job = jobQueue.createJob('video_generation', {});
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    return await clickGenerateAndCollect(page, {
      jobId: job.id, model: 'Omni Flash', ratio: '9:16', duration: '8s', quantity: 1, prompt: 'p', ...request,
    }, deps);
  } finally {
    mock.timers.reset();
    jobQueue.completeJob(job.id, {});
  }
}

const ASB = 'https://flow.google.com/asb/';
const CREDIT_DIALOG = { text: 'La generación usará 24 créditos', buttons: ['Cancelar', 'Generar'] };

// ─── video tiles ───────────────────────────────────────────────────────────

test('a video tile that is still rendering gets no key; a finished one does', async () => {
  const tiles = [
    videoTile({ thumb: `${ASB}PLACEHOLDER`, pending: true }),
    videoTile({ thumb: `${ASB}LOADING`, loaded: false }),
    videoTile({ thumb: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }),
    videoTile(),
    videoTile({ thumb: `${ASB}DONE1` }),
    videoTile({ thumb: `${ASB}DONE2`, video: `${ASB}DONE2=mm,22,15` }),
  ];
  const document = { querySelectorAll: (sel) => (sel === 'flow-video-tile' ? tiles : []) };
  const read = await readVideoTiles({ evaluate: evaluateWith(document) });
  assert.equal(read.length, 6);
  assert.deepEqual(read.slice(0, 4).map((t) => t.key), [null, null, null, null]);
  assert.equal(read[4].key, `${ASB}DONE1`);
  assert.equal(read[4].videoUrl, null);
  assert.equal(read[5].key, `${ASB}DONE2`);
  assert.equal(read[5].videoUrl, `${ASB}DONE2=mm,22,15`);
});

// ─── paid path ─────────────────────────────────────────────────────────────

test('a URL lookup that fails after the paid click still returns the generation', async () => {
  const page = fakeFlowPage({
    tiles: [videoTile({ thumb: `${ASB}NEW1` })],
    hoverError: new Error('locator.hover: element is not attached to the DOM'),
  });
  const downloads = [];
  const result = await runPaid(page, {}, { download: async (args) => { downloads.push(args); return { files: [], failed: [] }; } });

  assert.equal(page.state.generateClicks, 1);
  assert.equal(page.state.hovers, 1);
  assert.equal(result.status, 'completed');
  assert.equal(result.credits_consumed, true);
  assert.deepEqual(result.video_urls, []);
  assert.match(result.download_error, /not attached to the DOM/);
  assert.equal(result.project_url, 'https://flow.google.com/project/test-project');
  assert.match(result.message, /https:\/\/flow\.google\.com\/project\/test-project/);
  assert.deepEqual(downloads, []);
});

test('when one of two URL lookups fails, the other video is still saved', async () => {
  const page = fakeFlowPage({
    tiles: [
      videoTile({ thumb: `${ASB}NEW1`, video: `${ASB}NEW1=mm,22,15` }),
      videoTile({ thumb: `${ASB}NEW2` }),
    ],
    hoverError: new Error('hover intercepted'),
  });
  const downloads = [];
  const result = await runPaid(page, { quantity: 2 }, {
    download: async (args) => { downloads.push(args); return { files: ['/d/flow-1.mp4'], failed: [] }; },
  });

  assert.equal(page.state.generateClicks, 1);
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.video_urls, [`${ASB}NEW1=mm,22,15`]);
  assert.deepEqual(downloads, [{ urls: [`${ASB}NEW1=mm,22,15`] }]);
  assert.deepEqual(result.files, ['/d/flow-1.mp4']);
  assert.match(result.download_error, /hover intercepted/);
  assert.equal(result.project_url, 'https://flow.google.com/project/test-project');
});

test('a partially failed download is reported when more than one video was made', async () => {
  const page = fakeFlowPage({
    tiles: [
      videoTile({ thumb: `${ASB}NEW1`, video: `${ASB}NEW1=mm,22,15` }),
      videoTile({ thumb: `${ASB}NEW2`, video: `${ASB}NEW2=mm,22,15` }),
    ],
  });
  const result = await runPaid(page, { quantity: 2 }, {
    download: async () => ({ files: ['/d/flow-1.mp4'], failed: [{ url: `${ASB}NEW2=mm,22,15`, status: 403 }] }),
  });

  assert.equal(result.status, 'completed');
  assert.equal(result.video_urls.length, 2);
  assert.deepEqual(result.files, ['/d/flow-1.mp4']);
  assert.match(result.download_error, /1 of 2/);
  assert.match(result.download_error, /403/);
  assert.match(result.message, /Saved to disk: \/d\/flow-1\.mp4/);
});

test('only one spend confirmation is accepted per call, however often Flow asks', async () => {
  const page = fakeFlowPage({
    tiles: [videoTile({ thumb: `${ASB}NEW1`, video: `${ASB}NEW1=mm,22,15` })],
    dialogs: [CREDIT_DIALOG],
  });
  const result = await runPaid(page, {}, { download: async () => ({ files: ['/d/flow-1.mp4'], failed: [] }) });

  assert.equal(page.state.generateClicks, 1);
  assert.deepEqual(page.state.dialogClicks, ['La generación usará 24 créditos -> Generar']);
  assert.equal(result.flow_mode, 'dialog');
  assert.equal(result.status, 'completed');
  assert.equal(result.download_error, null);
});

test('one dialog sweep accepts at most one spend dialog, and still accepts consent', async () => {
  const consent = { text: 'Confirma que tienes los derechos de esta imagen', buttons: ['Cancelar', 'Acepto'] };
  const page = fakeFlowPage({ started: true, dialogs: [CREDIT_DIALOG, consent, { ...CREDIT_DIALOG }] });
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const accepted = await acceptBlockingDialogs(page, { allowSpend: true });
    assert.equal(accepted.length, 2);
    assert.deepEqual(page.state.dialogClicks, [
      'La generación usará 24 créditos -> Generar',
      'Confirma que tienes los derechos de esta imagen -> Acepto',
    ]);
  } finally {
    mock.timers.reset();
  }
});

// ─── reference images: reuse what the project already holds ────────────────

/**
 * Just enough of Flow's prompt box and ingredient picker for
 * attachReferenceImages. `rows` are the picker's asset rows (newest first).
 * onRowClick: what clicking a row does ('chip' attaches it, 'nothing').
 * onUpload: what an upload does ('chip', 'row' = lands as a new row, 'nothing').
 */
function pickerPage({ rows = [], onRowClick = 'chip', onUpload = 'chip' } = {}) {
  const state = { chips: 0, pickerOpen: false, uploadClicks: 0, rowClicks: [], searches: [], chooser: null };
  const rowEl = (r) => ({
    querySelector: (sel) => {
      if (sel === '.asset-title') return { textContent: r.title };
      if (sel === 'img[src]') return r.ready ? {} : null;
      return null;
    },
  });
  const document = {
    querySelector: (sel) => (sel === 'flow-add-menu-popover-content' && state.pickerOpen ? {} : null),
    querySelectorAll: (sel) => {
      if (!state.pickerOpen) return [];
      if (sel === 'flow-add-menu-popover-content [role="option"]') return rows.map(rowEl);
      if (sel === 'flow-add-menu-popover-content [role="option"] .asset-title') return rows.map((r) => ({ textContent: r.title }));
      return [];
    },
  };
  const nothing = { count: async () => 0, isVisible: async () => false, click: async () => {}, filter: () => nothing, first: () => nothing };
  const upload = {
    click: async () => {
      state.uploadClicks += 1;
      state.chooser({
        setFiles: async (file) => {
          if (onUpload === 'chip') state.chips += 1;
          if (onUpload === 'row') rows.unshift({ title: file.split('/').pop(), ready: true });
          if (onUpload === 'placeholder') rows.unshift({ title: file.split('/').pop(), ready: false });
        },
      });
    },
  };
  const picker = {
    waitFor: async () => { if (!state.pickerOpen) throw new Error('picker did not open'); },
    isVisible: async () => state.pickerOpen,
    locator: (sel) => {
      if (sel === '[role="option"]') {
        return {
          nth: (i) => ({
            click: async () => {
              state.rowClicks.push(i);
              if (onRowClick === 'chip') { state.chips += 1; state.pickerOpen = false; }
            },
          }),
        };
      }
      // Buttons: only "upload…" is found by these filters; no "Add to prompt" control.
      return { filter: ({ hasText }) => ({ first: () => (hasText.test('upload Cargar contenido multimedia') ? upload : nothing) }) };
    },
  };
  return {
    state,
    evaluate: evaluateWith(document),
    waitForEvent: (name) => new Promise((resolve) => {
      assert.equal(name, 'filechooser');
      state.chooser = resolve;
    }),
    waitForTimeout: async (ms) => { mock.timers.tick(ms); },
    keyboard: { press: async (key) => { if (key === 'Escape') state.pickerOpen = false; } },
    mouse: { move: async () => {} },
    locator(sel) {
      if (sel === 'flow-base-prompt-box flow-ingredient-chip') return { count: async () => state.chips };
      if (sel.startsWith('flow-base-prompt-box button[aria-haspopup="true"]')) {
        const add = { filter: () => add, first: () => add, click: async () => { state.pickerOpen = true; } };
        return add;
      }
      if (sel === 'flow-add-menu-popover-content') return { first: () => picker };
      if (sel === 'flow-add-menu-popover-content input') {
        return { first: () => ({ isVisible: async () => state.pickerOpen, fill: async (text) => { state.searches.push(text); } }) };
      }
      if (sel.includes('div[role="textbox"]')) return { first: () => ({ click: async () => {} }) };
      return nothing;
    },
  };
}

async function withClock(fn) {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  try {
    return await fn();
  } finally {
    mock.timers.reset();
  }
}

test('a picker row is reused only when its title is the exact file name, a loaded one first', () => {
  const rows = [
    { title: 'cat-ref2.jpg', ready: true },
    { title: 'ref.png', ready: false },
    { title: 'ref.png', ready: true },
  ];
  assert.equal(findAssetRow(rows, 'ref.png'), 2);
  // Flow may load a row's thumbnail only once it is selected.
  assert.equal(findAssetRow([{ title: 'a.png', ready: true }, { title: 'ref.png', ready: false }], 'ref.png'), 1);
  assert.equal(findAssetRow(rows, 'cat-ref.jpg'), -1);
  assert.equal(findAssetRow(rows, 'ref'), -1);
  assert.equal(findAssetRow([], 'ref.png'), -1);
});

test('an image already in the project is picked from the picker instead of uploaded again', async () => {
  const page = pickerPage({ rows: [{ title: 'other.jpg', ready: true }, { title: 'ref.png', ready: true }] });
  const result = await withClock(() => attachReferenceImages(page, ['/refs/ref.png']));
  assert.deepEqual(result.attached, ['/refs/ref.png']);
  assert.deepEqual(result.reused, ['/refs/ref.png']);
  assert.equal(page.state.uploadClicks, 0);
  assert.deepEqual(page.state.rowClicks, [1]);
  assert.equal(page.state.chips, 1);
  assert.ok(page.state.searches.includes('ref.png'), 'the picker was searched for the file name');
});

test('a new image is uploaded once and attached', async () => {
  const page = pickerPage({ rows: [{ title: 'other.jpg', ready: true }, { title: 'ref.png.old', ready: true }] });
  const result = await withClock(() => attachReferenceImages(page, ['/refs/ref.png']));
  assert.deepEqual(result.attached, ['/refs/ref.png']);
  assert.deepEqual(result.reused, []);
  assert.equal(page.state.uploadClicks, 1);
  assert.equal(page.state.chips, 1);
});

test('an upload that lands as a picker row is then selected as the ingredient', async () => {
  const page = pickerPage({ onUpload: 'row' });
  const result = await withClock(() => attachReferenceImages(page, ['/refs/new.png']));
  assert.deepEqual(result.attached, ['/refs/new.png']);
  assert.equal(page.state.uploadClicks, 1);
  assert.deepEqual(page.state.rowClicks, [0]);
  assert.equal(page.state.chips, 1);
});

test('an uploaded row that keeps its placeholder icon is still selected, after a short grace', async () => {
  const page = pickerPage({ onUpload: 'placeholder' });
  const started = 1_000_000;
  const result = await withClock(async () => {
    const r = await attachReferenceImages(page, ['/refs/known.png']);
    assert.ok(Date.now() - started < 30000, `took ${Date.now() - started} ms`);
    return r;
  });
  assert.deepEqual(result.attached, ['/refs/known.png']);
  assert.deepEqual(page.state.rowClicks, [0]);
  assert.equal(page.state.uploadClicks, 1);
});

test('an existing row that does not attach falls back to a single upload', async () => {
  const page = pickerPage({ rows: [{ title: 'ref.png', ready: true }], onRowClick: 'nothing', onUpload: 'chip' });
  const result = await withClock(() => attachReferenceImages(page, ['/refs/ref.png']));
  assert.deepEqual(result.attached, ['/refs/ref.png']);
  assert.deepEqual(result.reused, []);
  assert.equal(page.state.uploadClicks, 1);
});

test('an upload that never finishes fails fast with a clear error', async () => {
  const page = pickerPage({ onUpload: 'nothing' });
  const started = 1_000_000;
  await withClock(() => assert.rejects(attachReferenceImages(page, ['/refs/stuck.png']), (err) => {
    assert.equal(err.code, 'UNKNOWN_UI_CHANGE');
    assert.match(err.message, /Reference image stuck\.png did not finish uploading within 30 s/);
    assert.match(err.message, /Nothing was generated/);
    assert.ok(Date.now() - started <= 45000, `gave up after ${Date.now() - started} ms`);
    return true;
  }));
  assert.equal(page.state.uploadClicks, 1);
});
