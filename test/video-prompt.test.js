import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileVideoPrompt,
  MODES,
  CAMERAS,
  MODEL_CAPABILITIES,
} from '../src/prompting/video-prompt.js';
import {
  handleCompileVideoPrompt,
  COMPILE_VIDEO_PROMPT_TOOL,
} from '../src/tools/compile-video-prompt.js';

const base = {
  subject: 'a woman in her twenties in a cozy knit sweater',
  action: 'she holds up a frosted glass serum bottle and smiles at the lens',
};

const words = (text) => text.trim().split(/\s+/).length;
const NEGATION = /\b(no|not|zero|without|never|don't|dont|doesn't|avoid|none|nothing)\b/i;

test('the prompt follows camera, subject, action, context, style, then audio lines', () => {
  const out = compileVideoPrompt({
    ...base,
    mode: 'ugc',
    context: 'a sunlit bathroom with white tiles',
    style: 'warm pastel grade',
    dialogue: { speaker: 'The woman', line: 'This serum fixed my dry skin in a week.', delivery: 'warmly' },
    sfx: 'a soft glass clink as she sets the bottle down',
    ambient: 'quiet morning birdsong through an open window',
  });

  assert.equal(out.prompt, [
    `${CAMERAS.handheld_selfie}. A woman in her twenties in a cozy knit sweater. `
      + 'She holds up a frosted glass serum bottle and smiles at the lens. '
      + `A sunlit bathroom with white tiles. ${MODES.ugc.style}. ${MODES.ugc.look}. Warm pastel grade.`,
    'The woman says, warmly: "This serum fixed my dry skin in a week."',
    'SFX: a soft glass clink as she sets the bottle down',
    'Ambient noise: quiet morning birdsong through an open window',
  ].join('\n'));
  assert.deepEqual(out.warnings, []);
});

test('dialogue arrays render one quoted line each, delivery optional, and sfx arrays one line each', () => {
  const out = compileVideoPrompt({
    ...base,
    mode: 'tv_spot',
    dialogue: [
      { speaker: 'The woman', line: 'Ready?' },
      { speaker: 'A man off camera', line: 'Always.', delivery: 'laughing' },
    ],
    sfx: ['a cap clicks open', 'a drop lands on skin'],
  });

  const lines = out.prompt.split('\n');
  assert.deepEqual(lines.slice(1), [
    'The woman says: "Ready?"',
    'A man off camera says, laughing: "Always."',
    'SFX: a cap clicks open',
    'SFX: a drop lands on skin',
  ]);
});

test('a dialogue entry without speaker or line is rejected', () => {
  assert.throws(
    () => compileVideoPrompt({ ...base, dialogue: { line: 'Hi.' } }),
    { message: 'Each dialogue entry needs "speaker" and "line" strings.' },
  );
});

test('S3: model, ratio and duration come back as parameters with defaults Omni Flash and 8s', () => {
  const out = compileVideoPrompt({ ...base });

  assert.equal(out.model, 'Omni Flash');
  assert.equal(out.duration, '8s');
  assert.equal(out.ratio, '9:16');
  assert.equal(out.mode, 'ugc');
  assert.equal(out.camera, 'handheld_selfie');
});

test('S3: duration and aspect ratio are never written into the prompt text', () => {
  assert.equal(Object.keys(MODES).length, 6);
  assert.equal(Object.keys(MODEL_CAPABILITIES).length, 6);
  for (const mode of Object.keys(MODES)) {
    for (const model of Object.keys(MODEL_CAPABILITIES)) {
      const out = compileVideoPrompt({
        ...base,
        mode,
        model,
        dialogue: { speaker: 'The woman', line: 'Hi.' },
      });
      assert.doesNotMatch(out.prompt, /duration|aspect ratio|\b\d+s\b|9:16|16:9|\bseconds?\b/i, `${mode} / ${model}`);
      assert.doesNotMatch(out.keyframe_prompt, /duration|aspect ratio|\b\d+s\b|9:16|16:9|\bseconds?\b/i, `${mode} / ${model}`);
    }
  }
});

test('S3: duration accepts 8, "8" and "8s" and returns the Flow UI form', () => {
  for (const duration of [8, '8', '8s']) {
    assert.equal(compileVideoPrompt({ ...base, duration }).duration, '8s');
  }
  assert.equal(compileVideoPrompt({ ...base, model: 'Omni Flash', duration: 10 }).duration, '10s');
});

test('S3: a duration the model does not support is rejected with the valid values', () => {
  assert.throws(
    () => compileVideoPrompt({ ...base, model: 'Veo 3.1 - Lite', duration: 5 }),
    { message: 'Veo 3.1 - Lite does not support a 5s duration. Valid durations: 8s' },
  );
  assert.throws(
    () => compileVideoPrompt({ ...base, model: 'Veo 3.1 - Fast', duration: '6s' }),
    { message: 'Veo 3.1 - Fast does not support a 6s duration. Valid durations: 8s' },
  );
  assert.throws(
    () => compileVideoPrompt({ ...base, duration: 'long' }),
    { message: 'Omni Flash does not support a "long" duration. Valid durations: 4s, 6s, 8s, 10s' },
  );
});

test('S3: an unknown model is rejected with the valid models', () => {
  assert.throws(
    () => compileVideoPrompt({ ...base, model: 'Veo 2' }),
    { message: 'Unknown model "Veo 2". Valid models: Omni Flash, Omni 1.2 Flash, Omni 1.1 Flash, Veo 3.1 - Lite, Veo 3.1 - Fast, Veo 3.1 - Quality' },
  );
});

test('S3: a pinned Omni Flash version is accepted and passed through for flow_generate_video', () => {
  const out = compileVideoPrompt({ ...base, model: 'Omni 1.1 Flash', duration: 10, reference_count: 7 });
  assert.equal(out.model, 'Omni 1.1 Flash');
  assert.equal(out.duration, '10s');
});

test('S4: each mode decides the default ratio', () => {
  const expected = {
    ugc: '9:16',
    ugc_how_to: '9:16',
    ugc_unboxing: '9:16',
    product_showcase: '9:16',
    product_review: '9:16',
    tv_spot: '16:9',
  };
  for (const [mode, ratio] of Object.entries(expected)) {
    assert.equal(compileVideoPrompt({ ...base, mode }).ratio, ratio, mode);
  }
});

test('S4: an explicit ratio overrides the mode default', () => {
  assert.equal(compileVideoPrompt({ ...base, mode: 'tv_spot', ratio: '9:16' }).ratio, '9:16');
  assert.equal(compileVideoPrompt({ ...base, mode: 'ugc', ratio: '16:9' }).ratio, '16:9');
});

test('S4: a ratio other than 9:16 or 16:9 is rejected', () => {
  assert.throws(
    () => compileVideoPrompt({ ...base, ratio: '1:1' }),
    { message: 'Unsupported ratio "1:1". Valid ratios: 9:16, 16:9' },
  );
});

test('S5: an unknown mode is an error naming the valid modes', () => {
  assert.throws(
    () => compileVideoPrompt({ ...base, mode: 'ugcc' }),
    { message: 'Unknown mode "ugcc". Valid modes: ugc, ugc_how_to, ugc_unboxing, product_showcase, product_review, tv_spot' },
  );
});

test('S5: an unknown camera is an error naming the valid cameras', () => {
  assert.throws(
    () => compileVideoPrompt({ ...base, camera: 'selfie' }),
    {
      message: 'Unknown camera "selfie". Valid cameras: handheld_selfie, handheld_tracking, dolly_in, '
        + 'dolly_zoom, crash_zoom, orbit_180, fpv_drone, crane_up, macro_push',
    },
  );
});

test('S5: the mode picks the default camera and an explicit camera wins', () => {
  const tv = compileVideoPrompt({ ...base, mode: 'tv_spot' });
  assert.equal(tv.camera, 'dolly_in');
  assert.ok(tv.prompt.startsWith(`${CAMERAS.dolly_in}.`));

  const crane = compileVideoPrompt({ ...base, mode: 'tv_spot', camera: 'crane_up' });
  assert.equal(crane.camera, 'crane_up');
  assert.ok(crane.prompt.startsWith(`${CAMERAS.crane_up}.`));
});

test('S6: no camera preset carries a fixed timing', () => {
  assert.equal(Object.keys(CAMERAS).length, 9);
  for (const [name, text] of Object.entries(CAMERAS)) {
    assert.doesNotMatch(text, /\b\d+\s*(s|secs?|seconds?)\b|\bover \d|\bseconds?\b/i, name);
  }
});

test('S7: dialogue longer than duration * 2.5 words warns', () => {
  const line = Array.from({ length: 21 }, (_, i) => `word${i}`).join(' ');
  const out = compileVideoPrompt({ ...base, dialogue: { speaker: 'The woman', line } });
  assert.deepEqual(out.warnings, [
    'Dialogue has 21 words but 8s fits about 20; shorten it so the line is spoken in full.',
  ]);

  const fits = Array.from({ length: 20 }, (_, i) => `word${i}`).join(' ');
  assert.deepEqual(compileVideoPrompt({ ...base, dialogue: { speaker: 'The woman', line: fits } }).warnings, []);
});

test('S7: a speaking-presenter mode without dialogue warns the presenter will stay silent', () => {
  for (const mode of ['ugc', 'ugc_how_to', 'ugc_unboxing', 'product_review']) {
    assert.deepEqual(compileVideoPrompt({ ...base, mode }).warnings, [
      `Mode "${mode}" expects a speaking presenter but no dialogue was given; the presenter will likely stay silent. Add a dialogue line.`,
    ], mode);
  }
  for (const mode of ['product_showcase', 'tv_spot']) {
    assert.deepEqual(compileVideoPrompt({ ...base, mode }).warnings, [], mode);
  }
});

test('S8: with reference images the prompt opens with the ingredients phrasing and skips the frame description', () => {
  const out = compileVideoPrompt({
    mode: 'product_showcase',
    product: 'the frosted glass serum bottle',
    context: 'a marble pedestal in a white studio',
    action: 'a golden droplet slides down the glass',
    reference_count: 1,
    sfx: 'a soft chime',
  });

  assert.equal(out.prompt, [
    'Using the provided reference image of the frosted glass serum bottle, animate the scene as shown. '
      + `${CAMERAS.orbit_180}. A golden droplet slides down the glass. ${MODES.product_showcase.style}.`,
    'SFX: a soft chime',
  ].join('\n'));
  assert.doesNotMatch(out.prompt, /marble pedestal/);
  assert.equal(out.keyframe_prompt, null);
});

test('S8: several reference images use the plural and name subject and product', () => {
  const out = compileVideoPrompt({
    ...base,
    mode: 'tv_spot',
    product: 'the serum bottle',
    reference_count: 2,
  });
  assert.ok(out.prompt.startsWith(
    'Using the provided reference images of a woman in her twenties in a cozy knit sweater and the serum bottle, animate the scene as shown. ',
  ));
  assert.equal(out.keyframe_prompt, null);
});

test('S8: without references a still keyframe prompt is returned, with no motion or audio', () => {
  const out = compileVideoPrompt({
    ...base,
    mode: 'ugc',
    product: 'a frosted glass serum bottle',
    context: 'a sunlit bathroom with white tiles',
    dialogue: { speaker: 'The woman', line: 'Hi.' },
    sfx: 'a clink',
  });

  assert.equal(
    out.keyframe_prompt,
    'A woman in her twenties in a cozy knit sweater, with a frosted glass serum bottle clearly visible. '
      + `A sunlit bathroom with white tiles. ${MODES.ugc.look}. ${MODES.ugc.still}.`,
  );
  assert.doesNotMatch(out.keyframe_prompt, /SFX|says|Ambient|holds up|dolly|orbit|zoom/);
});

test('S8: reference_count above the model cap is rejected', () => {
  assert.throws(
    () => compileVideoPrompt({ ...base, model: 'Veo 3.1 - Fast', reference_count: 4 }),
    { message: 'Veo 3.1 - Fast accepts at most 3 reference images, got 4. Valid reference_count: 0-3' },
  );
  assert.throws(
    () => compileVideoPrompt({ ...base, model: 'Veo 3.1 - Quality', reference_count: 1 }),
    { message: 'Veo 3.1 - Quality accepts at most 0 reference images, got 1. Valid reference_count: 0-0' },
  );
  assert.throws(
    () => compileVideoPrompt({ ...base, model: 'Omni Flash', reference_count: 8 }),
    { message: 'Omni Flash accepts at most 7 reference images, got 8. Valid reference_count: 0-7' },
  );
  assert.equal(compileVideoPrompt({ ...base, model: 'Omni Flash', reference_count: 7 }).keyframe_prompt, null);
});

test('S8: subject and action are required only when no reference image supplies the frame', () => {
  assert.throws(
    () => compileVideoPrompt({ action: base.action }),
    { message: '"subject" is required when reference_count is 0.' },
  );
  assert.throws(
    () => compileVideoPrompt({ subject: base.subject }),
    { message: '"action" is required when reference_count is 0.' },
  );
  const out = compileVideoPrompt({ product: 'the serum bottle', reference_count: 1, mode: 'tv_spot' });
  assert.ok(out.prompt.startsWith('Using the provided reference image of the serum bottle, '));
});

test('S9: negations in user fields warn, dialogue lines are exempt', () => {
  const out = compileVideoPrompt({
    ...base,
    mode: 'tv_spot',
    context: 'a kitchen with zero clutter',
    style: 'no artificial lights, never shaky',
    dialogue: { speaker: 'The woman', line: "Don't skip this step." },
  });
  assert.deepEqual(out.warnings, [
    'Field "context" uses negation ("zero"); describe what should appear instead, Veo follows positive phrasing better.',
    'Field "style" uses negation ("no", "never"); describe what should appear instead, Veo follows positive phrasing better.',
  ]);
});

test('S9: every mode and camera preset is phrased positively', () => {
  assert.equal(Object.keys(CAMERAS).length, 9);
  assert.equal(Object.keys(MODES).length, 6);
  for (const [name, text] of Object.entries(CAMERAS)) {
    assert.doesNotMatch(text, NEGATION, name);
  }
  for (const [name, mode] of Object.entries(MODES)) {
    assert.doesNotMatch(`${mode.style} ${mode.look} ${mode.still}`, NEGATION, name);
  }
});

test('S9: token_estimate is ceil(words * 1.3) and over 200 warns', () => {
  const short = compileVideoPrompt({ ...base, mode: 'tv_spot' });
  assert.equal(short.token_estimate, Math.ceil(words(short.prompt) * 1.3));

  const action = Array.from({ length: 160 }, () => 'spins').join(' ');
  const long = compileVideoPrompt({ ...base, mode: 'tv_spot', action });
  assert.ok(long.token_estimate > 200);
  assert.deepEqual(long.warnings, [
    `Prompt is about ${long.token_estimate} tokens; keep it under ~200 tokens, longer prompts distort.`,
  ]);
});

test('beats render as Google timestamp lines before the audio', () => {
  const out = compileVideoPrompt({
    ...base,
    mode: 'tv_spot',
    beats: [
      { start: 0, end: 2, shot: 'Close-up of the bottle on the counter' },
      { start: 2, end: 8, shot: 'Medium shot as she lifts it to the light' },
    ],
    ambient: 'soft room tone',
  });
  assert.deepEqual(out.prompt.split('\n').slice(1), [
    '[00:00-00:02] Close-up of the bottle on the counter',
    '[00:02-00:08] Medium shot as she lifts it to the light',
    'Ambient noise: soft room tone',
  ]);
});

test('a beat outside the clip is rejected', () => {
  assert.throws(
    () => compileVideoPrompt({ ...base, beats: [{ start: 6, end: 10, shot: 'Wide shot' }] }),
    { message: 'Beat 1 needs a "shot" and numeric start < end within the 8s clip.' },
  );
});

test('the MCP handler returns the compiler output unchanged', () => {
  const args = { ...base, mode: 'tv_spot', duration: '8s', model: 'Veo 3.1 - Fast' };
  assert.deepEqual(handleCompileVideoPrompt(args), compileVideoPrompt(args));
  assert.throws(() => handleCompileVideoPrompt({ ...base, mode: 'nope' }), /Valid modes/);
});

test('the tool definition is flow_compile_video_prompt and lists every input field', () => {
  assert.equal(COMPILE_VIDEO_PROMPT_TOOL.name, 'flow_compile_video_prompt');
  assert.match(COMPILE_VIDEO_PROMPT_TOOL.description, /flow_generate_video/);
  assert.equal(COMPILE_VIDEO_PROMPT_TOOL.inputSchema.type, 'object');
  assert.deepEqual(
    Object.keys(COMPILE_VIDEO_PROMPT_TOOL.inputSchema.properties).sort(),
    [
      'action', 'ambient', 'beats', 'camera', 'context', 'dialogue', 'duration', 'mode',
      'model', 'product', 'ratio', 'reference_count', 'sfx', 'style', 'subject',
    ],
  );
  assert.deepEqual(COMPILE_VIDEO_PROMPT_TOOL.inputSchema.properties.mode.enum, Object.keys(MODES));
  assert.deepEqual(COMPILE_VIDEO_PROMPT_TOOL.inputSchema.properties.camera.enum, Object.keys(CAMERAS));
  assert.deepEqual(COMPILE_VIDEO_PROMPT_TOOL.inputSchema.properties.model.enum, Object.keys(MODEL_CAPABILITIES));
});
