// Pure prompt compiler for Google Flow video (Veo 3.1 / Omni Flash).
// Follows Google's formula: Cinematography + Subject + Action + Context + Style & ambiance,
// then audio lines. Duration and ratio are parameters for flow_generate_video, never prompt text.

// Higgsfield Marketing Studio modes. `still` is the composition used for the keyframe image.
export const MODES = {
  ugc: {
    style: 'Authentic user-generated social video with a casual organic feel, filmed on a front-facing smartphone camera',
    look: 'Natural soft daylight from a nearby window, realistic skin texture and gentle ambient shadows',
    still: 'Candid smartphone photo, eye-level medium close-up framing with the presenter centered',
    camera: 'handheld_selfie',
    ratio: '9:16',
    presenter: true,
  },
  ugc_how_to: {
    style: 'Casual tutorial-style social video, a presenter demonstrating each step clearly to camera',
    look: 'Bright even daylight, tidy home setting, hands and product in crisp focus',
    still: 'Candid smartphone photo, eye-level medium shot with hands and product in clear view',
    camera: 'handheld_selfie',
    ratio: '9:16',
    presenter: true,
  },
  ugc_unboxing: {
    style: 'Unboxing social video, a presenter opening premium tactile packaging on a clean tabletop',
    look: 'Warm morning domestic light, crisp reflections on the packaging, cozy modern apartment',
    still: 'Candid smartphone photo, slightly high-angle medium close-up over the tabletop with the packaging in clear view',
    camera: 'handheld_selfie',
    ratio: '9:16',
    presenter: true,
  },
  product_showcase: {
    style: 'Polished commercial product reveal on a pristine studio set, graceful slow motion, hero aesthetic',
    look: 'Sculpted rim lighting, dual-tone backlight, soft directional key light and subtle volumetric haze',
    still: 'Hero product shot, product centered with generous clean space around it, tack-sharp detail',
    camera: 'orbit_180',
    ratio: '9:16',
    presenter: false,
  },
  product_review: {
    style: 'Honest product review social video, a presenter sharing a genuine opinion straight to camera',
    look: 'Natural window light, lived-in home setting, realistic skin texture',
    still: 'Candid smartphone photo, eye-level medium close-up with the presenter holding the product toward the lens',
    camera: 'handheld_selfie',
    ratio: '9:16',
    presenter: true,
  },
  tv_spot: {
    style: 'Broadcast television commercial with premium brand pacing, cinematic color grade and 35mm filmic texture',
    look: 'Cinematic three-point lighting, motivated practical lights, rich contrast with deep clean blacks',
    still: 'Cinematic medium-wide composition, rule-of-thirds framing, 35mm film still',
    camera: 'dolly_in',
    ratio: '16:9',
    presenter: false,
  },
};

// Camera moves from the original higgsfield_engine.py, without fixed timing so any duration fits.
export const CAMERAS = {
  handheld_selfie: 'Handheld smartphone selfie shot, subtle natural wrist sway, eye-level, intimate front-facing lens perspective',
  handheld_tracking: 'Handheld tracking shot following the subject at a natural walking pace, gentle operator sway, immersive perspective',
  dolly_in: 'Slow cinematic dolly in toward the subject, framing gradually tightening, steady fluid movement',
  dolly_zoom: 'Cinematic dolly zoom vertigo effect, the background stretches and warps while the subject holds the same scale in frame',
  crash_zoom: 'Sudden fast crash zoom in on the subject, high impact, crisp focus snap',
  orbit_180: 'Smooth 180-degree orbit around the subject at constant eye level, shallow depth of field, steady lateral arc',
  fpv_drone: 'Dynamic FPV drone glide weaving forward at a brisk pace, wide-angle lens, subtle kinetic motion blur',
  crane_up: 'Vertical crane shot rising smoothly from ground level to a high angle, gradually revealing the full environment',
  macro_push: 'Extreme close-up macro push across the product surface texture, razor-thin depth of field, gentle glide',
};

// Names flow_generate_video accepts. "Omni Flash" means the newest listed version; a versioned
// name pins one. Durations are what Flow's Pro plan offers (measured 2026-11-06), limited to
// the config `durations` list: Omni 1.2 offers 3-15 s, every Veo 3.1 model only 8 s.
export const MODEL_CAPABILITIES = {
  'Omni Flash': { durations: [4, 6, 8, 10], maxReferences: 7 },
  'Omni 1.2 Flash': { durations: [4, 6, 8, 10], maxReferences: 7 },
  'Omni 1.1 Flash': { durations: [4, 6, 8, 10], maxReferences: 7 },
  'Veo 3.1 - Lite': { durations: [8], maxReferences: 3 },
  'Veo 3.1 - Fast': { durations: [8], maxReferences: 3 },
  'Veo 3.1 - Quality': { durations: [8], maxReferences: 0 },
};

export const VIDEO_RATIOS = ['9:16', '16:9'];
export const DEFAULT_MODE = 'ugc';
export const DEFAULT_MODEL = 'Omni Flash';
export const DEFAULT_DURATION = 8;

const MAX_TOKENS = 200;
const WORDS_PER_SECOND = 2.5;
const NEGATIONS = ['no', 'not', 'zero', 'without', 'never', "don't", 'dont', "doesn't", 'avoid', 'none', 'nothing'];
const NEGATION_RE = new RegExp(`\\b(${NEGATIONS.join('|')})\\b`, 'gi');

const countWords = (text) => (text.trim() ? text.trim().split(/\s+/).length : 0);
const clean = (text) => String(text ?? '').trim().replace(/[\s.;,]+$/, '');
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const sentence = (text) => `${capitalize(clean(text))}.`;
const toList = (value) => (value == null ? [] : Array.isArray(value) ? value : [value]);

function pick(table, key, label, plural) {
  if (!Object.hasOwn(table, key)) {
    throw new Error(`Unknown ${label} "${key}". Valid ${plural}: ${Object.keys(table).join(', ')}`);
  }
  return table[key];
}

function parseDuration(value, model) {
  const { durations } = MODEL_CAPABILITIES[model];
  const raw = value ?? DEFAULT_DURATION;
  const match = /^(\d+)s?$/.exec(String(raw).trim());
  const seconds = match ? Number(match[1]) : NaN;
  if (!durations.includes(seconds)) {
    const shown = match ? `${seconds}s` : `"${raw}"`;
    throw new Error(`${model} does not support a ${shown} duration. Valid durations: ${durations.map((d) => `${d}s`).join(', ')}`);
  }
  return seconds;
}

function parseReferenceCount(value, model) {
  const count = Number(value ?? 0);
  const { maxReferences } = MODEL_CAPABILITIES[model];
  if (!Number.isInteger(count) || count < 0 || count > maxReferences) {
    throw new Error(`${model} accepts at most ${maxReferences} reference images, got ${value}. Valid reference_count: 0-${maxReferences}`);
  }
  return count;
}

function parseDialogue(value) {
  return toList(value).map((entry) => {
    if (typeof entry?.speaker !== 'string' || typeof entry?.line !== 'string' || !entry.speaker.trim() || !entry.line.trim()) {
      throw new Error('Each dialogue entry needs "speaker" and "line" strings.');
    }
    return {
      speaker: capitalize(clean(entry.speaker)),
      line: entry.line.trim().replace(/^["“]|["”]$/g, ''),
      delivery: entry.delivery ? clean(entry.delivery) : '',
    };
  });
}

const pad = (seconds) => `00:${String(seconds).padStart(2, '0')}`;

function renderBeats(beats, duration) {
  return toList(beats).map((beat, i) => {
    const { start, end, shot } = beat ?? {};
    const valid = typeof shot === 'string' && shot.trim()
      && Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start < end && end <= duration;
    if (!valid) {
      throw new Error(`Beat ${i + 1} needs a "shot" and numeric start < end within the ${duration}s clip.`);
    }
    return `[${pad(start)}-${pad(end)}] ${clean(shot)}`;
  });
}

function negationWarnings(fields) {
  const warnings = [];
  for (const [name, values] of fields) {
    const found = [];
    for (const value of toList(values)) {
      for (const match of String(value ?? '').replace(/’/g, "'").matchAll(NEGATION_RE)) {
        const word = match[1].toLowerCase();
        if (!found.includes(word)) found.push(word);
      }
    }
    if (found.length) {
      warnings.push(`Field "${name}" uses negation (${found.map((w) => `"${w}"`).join(', ')}); `
        + 'describe what should appear instead, Veo follows positive phrasing better.');
    }
  }
  return warnings;
}

export function compileVideoPrompt(input = {}) {
  const modeName = input.mode || DEFAULT_MODE;
  const mode = pick(MODES, modeName, 'mode', 'modes');
  const cameraName = input.camera || mode.camera;
  const camera = pick(CAMERAS, cameraName, 'camera', 'cameras');
  const model = input.model || DEFAULT_MODEL;
  pick(MODEL_CAPABILITIES, model, 'model', 'models');

  const ratio = input.ratio || mode.ratio;
  if (!VIDEO_RATIOS.includes(ratio)) {
    throw new Error(`Unsupported ratio "${ratio}". Valid ratios: ${VIDEO_RATIOS.join(', ')}`);
  }
  const duration = parseDuration(input.duration, model);
  const references = parseReferenceCount(input.reference_count, model);

  const subject = clean(input.subject);
  const action = clean(input.action);
  const product = clean(input.product);
  if (references === 0) {
    if (!subject) throw new Error('"subject" is required when reference_count is 0.');
    if (!action) throw new Error('"action" is required when reference_count is 0.');
  }

  const dialogue = parseDialogue(input.dialogue);
  const beats = renderBeats(input.beats, duration);
  const subjectLine = product ? `${subject}, with ${product} clearly visible` : subject;

  // With references the frame is already supplied: name it, then describe only motion and audio.
  let visual;
  if (references > 0) {
    const name = [subject, product].filter(Boolean).join(' and ') || 'the subject';
    const images = references > 1 ? 'images' : 'image';
    visual = [`Using the provided reference ${images} of ${name}, animate the scene as shown.`, camera, action, mode.style, input.style];
  } else {
    visual = [camera, subjectLine, action, input.context, mode.style, mode.look, input.style];
  }

  const lines = [
    visual.filter((part) => clean(part)).map(sentence).join(' '),
    ...beats,
    ...dialogue.map(({ speaker, line, delivery }) => `${speaker} says${delivery ? `, ${delivery}` : ''}: "${line}"`),
    ...toList(input.sfx).map(clean).filter(Boolean).map((sfx) => `SFX: ${sfx}`),
    ...(clean(input.ambient) ? [`Ambient noise: ${clean(input.ambient)}`] : []),
  ];
  const prompt = lines.join('\n');
  const tokenEstimate = Math.ceil(countWords(prompt) * 1.3);

  const keyframePrompt = references > 0
    ? null
    : [subjectLine, input.context, mode.look, input.style, mode.still].filter((part) => clean(part)).map(sentence).join(' ');

  const warnings = negationWarnings([
    ['subject', input.subject],
    ['product', input.product],
    ['action', input.action],
    ['context', input.context],
    ['style', input.style],
    ['sfx', input.sfx],
    ['ambient', input.ambient],
    ['beats', toList(input.beats).map((beat) => beat?.shot)],
    ['dialogue.delivery', dialogue.map((entry) => entry.delivery)],
  ]);
  if (tokenEstimate > MAX_TOKENS) {
    warnings.push(`Prompt is about ${tokenEstimate} tokens; keep it under ~${MAX_TOKENS} tokens, longer prompts distort.`);
  }
  const dialogueWords = dialogue.reduce((sum, entry) => sum + countWords(entry.line), 0);
  if (dialogueWords > duration * WORDS_PER_SECOND) {
    warnings.push(`Dialogue has ${dialogueWords} words but ${duration}s fits about ${Math.floor(duration * WORDS_PER_SECOND)}; `
      + 'shorten it so the line is spoken in full.');
  }
  if (mode.presenter && dialogue.length === 0) {
    warnings.push(`Mode "${modeName}" expects a speaking presenter but no dialogue was given; `
      + 'the presenter will likely stay silent. Add a dialogue line.');
  }

  return {
    prompt,
    keyframe_prompt: keyframePrompt,
    model,
    ratio,
    duration: `${duration}s`,
    mode: modeName,
    camera: cameraName,
    token_estimate: tokenEstimate,
    warnings,
  };
}
