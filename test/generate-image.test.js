import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_IMAGE_RATIO,
  resolveImageModel,
  normalizeImageRatio,
  imageUuid,
  fullSizeImageUrl,
  describeGeneratedImages,
} from '../src/image/image-params.js';
import {
  parseSettingsChip,
  checkStagedSettings,
  stripLeadingIcon,
  modelCandidates,
  matchModelOption,
  modelNameFromButton,
  pickNewMedia,
  parseCreditEstimate,
} from '../src/video/video-state.js';
import { assertImageGenerateSafe } from '../src/image/image-safety.js';
import { clickNewConfirmButton, countConfirmButtons, readImageTiles } from '../src/video/flow-video-ui.js';
import { handleGenerateImage } from '../src/tools/generate-image.js';
import { setPage } from '../src/browser/connect.js';

const IMAGE_MODELS = {
  'Nano Banana Pro': 'nano-banana-pro',
  'Nano Banana 2': 'nano-banana-2',
  'Imagen 4': 'imagen-4',
};
const RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16'];

// Read off the live es-419 model menu in Image mode on 2026-11-06.
const IMAGE_MENU = ['🍌 Nano Banana Pro', '🍌 Nano Banana 2 Lite', '🍌 Nano Banana 2.1'];

// ─── model and ratio ───────────────────────────────────────────────────────

test('the default image model is Nano Banana 2, as before', () => {
  assert.equal(DEFAULT_IMAGE_MODEL, 'Nano Banana 2');
  assert.equal(resolveImageModel(undefined, IMAGE_MODELS), 'Nano Banana 2');
  assert.equal(resolveImageModel('auto', IMAGE_MODELS), 'Nano Banana 2');
});

test('configured image models and the versions Flow lists for them are accepted', () => {
  assert.equal(resolveImageModel('Nano Banana Pro', IMAGE_MODELS), 'Nano Banana Pro');
  assert.equal(resolveImageModel('Imagen 4', IMAGE_MODELS), 'Imagen 4');
  assert.equal(resolveImageModel('Nano Banana 2.1', IMAGE_MODELS), 'Nano Banana 2.1');
  assert.equal(resolveImageModel('Nano Banana 2 Lite', IMAGE_MODELS), 'Nano Banana 2 Lite');
});

test('an unknown image model is an error naming the configured ones', () => {
  for (const bad of ['Veo 3.1 - Lite', 'Omni Flash', 'Nano Banana', 'Nano Banana 20']) {
    assert.throws(
      () => resolveImageModel(bad, IMAGE_MODELS),
      (err) => {
        assert.equal(err.code, 'MODEL_NOT_AVAILABLE');
        assert.match(err.message, /Nano Banana Pro, Nano Banana 2, Imagen 4/);
        assert.deepEqual(err.details.available, Object.keys(IMAGE_MODELS));
        return true;
      },
      `expected ${JSON.stringify(bad)} to be rejected`,
    );
  }
});

test('image ratio defaults to 16:9 and is validated against the configured ratios', () => {
  assert.equal(DEFAULT_IMAGE_RATIO, '16:9');
  assert.equal(normalizeImageRatio(undefined, RATIOS), '16:9');
  assert.equal(normalizeImageRatio('9:16', RATIOS), '9:16');
  assert.equal(normalizeImageRatio('3:4', RATIOS), '3:4');
  assert.throws(
    () => normalizeImageRatio('21:9', RATIOS),
    (err) => {
      assert.equal(err.code, 'RATIO_NOT_AVAILABLE');
      assert.match(err.message, /16:9, 4:3, 1:1, 3:4, 9:16/);
      return true;
    },
  );
});

// ─── settings chip in Image mode ───────────────────────────────────────────

test('an Image-mode chip shows the model instead of a mode word and still parses as image', () => {
  assert.deepEqual(parseSettingsChip(' 🍌 Nano Banana 2.1 crop_9_16 x1 '), {
    mode: 'image', resolution: null, duration: null, ratio: '9:16', quantity: 1,
  });
  assert.deepEqual(parseSettingsChip('🍌 Nano Banana Pro crop_portrait x2'), {
    mode: 'image', resolution: null, duration: null, ratio: '3:4', quantity: 2,
  });
  assert.equal(parseSettingsChip('Imagen 4 crop_square x1').mode, 'image');
  // A video chip never reads as image, whatever model it carries.
  assert.equal(parseSettingsChip('Video · 720p · 8 s crop_9_16 x1').mode, 'video');
  assert.equal(parseSettingsChip('crop_9_16 x1').mode, null);
});

test('staged image settings are checked against Image mode, not Video', () => {
  const chip = parseSettingsChip('🍌 Nano Banana Pro crop_9_16 x1');
  assert.deepEqual(checkStagedSettings({ mode: 'image', ratio: '9:16', quantity: 1 }, chip), []);
  assert.match(checkStagedSettings({ mode: 'image', ratio: '16:9', quantity: 1 }, chip).join(' '),
    /ratio requested 16:9 but Flow shows 9:16/);
  // Video mode staged while an image was asked for is a problem, never a pass.
  const video = parseSettingsChip('Video · 720p · 8 s crop_9_16 x1');
  assert.match(checkStagedSettings({ mode: 'image', ratio: '9:16', quantity: 1 }, video).join(' '),
    /mode is "video", expected "image"/);
  // Without a mode the check still expects video, as before.
  assert.match(checkStagedSettings({ ratio: '9:16', quantity: 1 }, chip).join(' '),
    /mode is "image", expected "video"/);
});

// ─── image model menu ──────────────────────────────────────────────────────

test('emoji icons are stripped like icon ligatures', () => {
  assert.equal(stripLeadingIcon('🍌 Nano Banana Pro'), 'Nano Banana Pro');
  assert.equal(stripLeadingIcon('volume_upVeo 3.1 - Lite'), 'Veo 3.1 - Lite');
  assert.equal(stripLeadingIcon(modelNameFromButton('🍌 Nano Banana 2.1 arrow_drop_down')), 'Nano Banana 2.1');
});

test('image models are matched exactly, or to the newer version Flow lists for them', () => {
  assert.equal(matchModelOption('Nano Banana Pro', IMAGE_MENU), '🍌 Nano Banana Pro');
  assert.equal(matchModelOption('Nano Banana 2 Lite', IMAGE_MENU), '🍌 Nano Banana 2 Lite');
  // "Nano Banana 2" is listed as its 2.1 version; the Lite tier is another model.
  assert.deepEqual(modelCandidates('Nano Banana 2', IMAGE_MENU), ['🍌 Nano Banana 2.1']);
  assert.ok(matchModelOption('Nano Banana 2', ['🍌 Nano Banana 2.1']));
  assert.equal(matchModelOption('Nano Banana 2', ['🍌 Nano Banana 2 Lite']), null);
  assert.equal(matchModelOption('Imagen 4', IMAGE_MENU), null);
  assert.equal(matchModelOption('Nano Banana', IMAGE_MENU), null);
});

// ─── new image detection ───────────────────────────────────────────────────

test('images that existed before the click are never reported as new', () => {
  const old = 'https://flow-content.google/image/old-1';
  const before = new Set([old]);
  const tiles = [
    { key: null, src: null },
    { key: 'https://flow-content.google/image/new-1', src: 'https://flow-content.google/image/new-1?Expires=1' },
    { key: old, src: `${old}?Expires=2` },
  ];
  assert.deepEqual(pickNewMedia(before, tiles, 4).map((t) => t.src),
    ['https://flow-content.google/image/new-1?Expires=1']);
  assert.deepEqual(pickNewMedia(before, [tiles[2]], 1), []);
});

test('the image uuid is read from current and legacy Flow media URLs', () => {
  assert.equal(
    imageUuid('https://flow-content.google/image/a6df407c-6758-4a92-a586-72f08faef14d?Expires=1&Signature=x'),
    'a6df407c-6758-4a92-a586-72f08faef14d',
  );
  assert.equal(
    imageUuid('https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=0b1c2d3e-aaaa-bbbb-cccc-0123456789ab'),
    '0b1c2d3e-aaaa-bbbb-cccc-0123456789ab',
  );
  assert.equal(imageUuid('https://flow.google.com/asb/ANqvLOapb5FT'), null);
  assert.equal(imageUuid(null), null);
});

test('the Image-mode credit line reads as zero credits', () => {
  assert.equal(parseCreditEstimate('x1 x2 x3 x4 La generación usará 0 créditos'), 0);
});

// ─── pre-click safety ──────────────────────────────────────────────────────

const IMAGE_CHIP = parseSettingsChip('🍌 Nano Banana Pro crop_9_16 x1');
const SAFE = { chip: IMAGE_CHIP, creditEstimate: 0, model: 'Nano Banana Pro', modelShown: '🍌 Nano Banana Pro' };

test('Generate is allowed only in Image mode, at a credit estimate of exactly 0, on the requested model', () => {
  assert.doesNotThrow(() => assertImageGenerateSafe(SAFE));
  assert.doesNotThrow(() => assertImageGenerateSafe({ ...SAFE, model: 'Nano Banana 2', modelShown: '🍌 Nano Banana 2.1' }));
});

test('an unknown credit estimate refuses to generate', () => {
  assert.throws(() => assertImageGenerateSafe({ ...SAFE, creditEstimate: null }), (err) => {
    assert.equal(err.code, 'UNKNOWN_UI_CHANGE');
    assert.match(err.message, /SAFETY BLOCK/);
    assert.match(err.message, /credit estimate/);
    return true;
  });
  assert.throws(() => assertImageGenerateSafe({ ...SAFE, creditEstimate: undefined }), /credit estimate/);
});

test('a non-zero credit estimate refuses to generate', () => {
  assert.throws(() => assertImageGenerateSafe({ ...SAFE, creditEstimate: 24 }), (err) => {
    assert.equal(err.code, 'UNKNOWN_UI_CHANGE');
    assert.match(err.message, /would use 24 credits/);
    assert.deepEqual(err.details, { creditEstimate: 24 });
    return true;
  });
});

test('a chip that is not in Image mode refuses to generate', () => {
  for (const text of ['Video · 720p · 8 s crop_9_16 x1', 'crop_9_16 x1']) {
    const chip = { text, ...parseSettingsChip(text) };
    assert.throws(() => assertImageGenerateSafe({ ...SAFE, chip }), (err) => {
      assert.equal(err.code, 'UNKNOWN_UI_CHANGE');
      assert.match(err.message, /not image/);
      return true;
    }, text);
  }
});

test('a model other than the requested one refuses to generate', () => {
  assert.throws(() => assertImageGenerateSafe({ ...SAFE, modelShown: '🍌 Nano Banana 2 Lite' }), (err) => {
    assert.equal(err.code, 'MODEL_NOT_AVAILABLE');
    assert.match(err.message, /Flow shows model "🍌 Nano Banana 2 Lite", requested "Nano Banana Pro"/);
    return true;
  });
});

// ─── confirmation after Generate ───────────────────────────────────────────

function buttonsPage(texts) {
  const clicks = [];
  return {
    clicks,
    waitForTimeout: async () => {},
    locator: () => ({
      allTextContents: async () => texts,
      nth: (i) => ({ click: async () => { clicks.push(texts[i]); } }),
    }),
  };
}

test('a new confirm button that spends is not clicked unless spending is allowed', async () => {
  for (const text of ['Generar', 'Continuar', 'Generate', 'Sí']) {
    const page = buttonsPage([text]);
    assert.equal(await countConfirmButtons(page), 0, text);
    assert.equal(await clickNewConfirmButton(page, 0), null, text);
    assert.equal(await clickNewConfirmButton(page, 0, { allowSpend: false }), null, text);
    assert.deepEqual(page.clicks, [], text);
  }
  // The video path passes its permission explicitly.
  const page = buttonsPage(['Generar']);
  assert.equal(await countConfirmButtons(page, { allowSpend: true }), 1);
  assert.equal(await clickNewConfirmButton(page, 0, { allowSpend: true }), 'Generar');
  assert.deepEqual(page.clicks, ['Generar']);
});

test('a new consent button is still clicked without spending permission', async () => {
  const page = buttonsPage(['Acepto']);
  assert.equal(await clickNewConfirmButton(page, 0), 'Acepto');
  assert.deepEqual(page.clicks, ['Acepto']);
});

// ─── reference images ──────────────────────────────────────────────────────

/** A page that records every call; a reference check must fail before any. */
function untouchedPage() {
  const calls = [];
  const page = new Proxy({}, {
    get: (_, prop) => {
      if (prop === 'screenshot') return async () => {};
      if (prop === 'then') return undefined;
      calls.push(String(prop));
      return () => { throw new Error(`page.${String(prop)} must not be called`); };
    },
  });
  return { page, calls };
}

test('reference_images that do not exist fail before Flow is touched', async () => {
  const { page, calls } = untouchedPage();
  setPage(page);
  try {
    await assert.rejects(
      handleGenerateImage({ prompt: 'a mug', reference_images: ['/nonexistent/flow-ref-missing.png'], auto_confirm: true }),
      (err) => {
        assert.equal(err.code, 'INVALID_PARAMS');
        assert.match(err.message, /Reference image\(s\) not found: \/nonexistent\/flow-ref-missing\.png/);
        return true;
      },
    );
    await assert.rejects(
      handleGenerateImage({ prompt: 'a mug', reference_images: 'ref.png' }),
      (err) => err.code === 'INVALID_PARAMS' && /reference_images must be an array of local file paths/.test(err.message),
    );
    assert.deepEqual(calls, []);
  } finally {
    setPage(null);
  }
});

// ─── full-size results ─────────────────────────────────────────────────────

// Live 2026-11-06: a grid tile is <img src="/asb/<token>=s512-rw"
// data-media-id="<uuid>">, a 512x512 webp; "=s0" serves the original.
const ASB = 'https://flow.google.com/asb/ANqvLOaP5_-0-F655NcfvbIRZ6kSPoteTJgYfcnCvu2o';
const UUID = '699945f3-2a6a-4889-ad52-83459abe2622';

test('a thumbnail URL is turned into its full-size original', () => {
  assert.equal(fullSizeImageUrl(`${ASB}=s512-rw`), `${ASB}=s0`);
  assert.equal(fullSizeImageUrl(`${ASB}=w400-h300-rw`), `${ASB}=s0`);
  assert.equal(fullSizeImageUrl(`${ASB}=s0`), `${ASB}=s0`);
  assert.equal(fullSizeImageUrl(ASB), `${ASB}=s0`);
  // Not a sized image URL: left alone.
  const signed = `https://flow-content.google/image/${UUID}?Expires=1&Signature=x`;
  assert.equal(fullSizeImageUrl(signed), signed);
  assert.equal(fullSizeImageUrl('https://flow.google.com/asb/VIDEO=mm,22,15'), 'https://flow.google.com/asb/VIDEO=mm,22,15');
  assert.equal(fullSizeImageUrl(null), null);
});

test('image tiles carry the media uuid Flow puts on the image', async () => {
  const img = { naturalWidth: 512, currentSrc: `${ASB}=s512-rw`, dataset: { mediaId: UUID }, getAttribute: () => `${ASB}=s512-rw` };
  const tile = { querySelector: (sel) => (sel === 'img[src]' ? img : null) };
  const page = {
    evaluate: async (fn) => {
      globalThis.document = { querySelectorAll: () => [tile] };
      try { return fn(); } finally { delete globalThis.document; }
    },
  };
  const [read] = await readImageTiles(page);
  assert.equal(read.mediaId, UUID);
  assert.equal(read.key, ASB);
});

test('generated images are reported by uuid and full-size URL, not by thumbnail', () => {
  const tiles = [
    { src: `${ASB}=s512-rw`, mediaId: UUID, key: ASB },
    { src: `https://flow-content.google/image/${UUID.replace('6', '7')}?Expires=1`, mediaId: null, key: 'k' },
  ];
  const { uuids, urls } = describeGeneratedImages(tiles);
  assert.deepEqual(uuids, [UUID, UUID.replace('6', '7')]);
  assert.deepEqual(urls, [`${ASB}=s0`, tiles[1].src]);
  for (const id of uuids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f-]{27}$/);
});
