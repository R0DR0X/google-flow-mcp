import test from 'node:test';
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
} from '../src/video/video-state.js';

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
