import {
  compileVideoPrompt,
  MODES,
  CAMERAS,
  MODEL_CAPABILITIES,
  VIDEO_RATIOS,
  DEFAULT_MODEL,
  DEFAULT_DURATION,
} from '../prompting/video-prompt.js';

const dialogueEntry = {
  type: 'object',
  properties: {
    speaker: { type: 'string', description: 'Who speaks, e.g. "The woman" or "A man off camera".' },
    line: { type: 'string', description: 'Exact words spoken, without surrounding quotes.' },
    delivery: { type: 'string', description: 'Optional delivery, e.g. "warmly" or "in a whisper".' },
  },
  required: ['speaker', 'line'],
};

export const COMPILE_VIDEO_PROMPT_TOOL = {
  name: 'flow_compile_video_prompt',
  description: 'Compile a Higgsfield-style video prompt for Google Flow (Veo 3.1 / Omni Flash) without opening the browser or spending credits. '
    + 'Call this BEFORE flow_generate_video, then pass the returned prompt as "prompt" and the returned model, ratio and duration through unchanged. '
    + 'Returns { prompt, keyframe_prompt, model, ratio, duration, mode, camera, token_estimate, warnings }. '
    + 'keyframe_prompt is a still-image prompt for a free Nano Banana keyframe (flow_generate_image) to attach as a reference image; it is null when reference_count > 0. '
    + 'Errors name the valid values; fix the input and call again. Read the warnings before generating.',
  inputSchema: {
    type: 'object',
    properties: {
      mode: { type: 'string', enum: Object.keys(MODES), description: 'Marketing Studio mode. Decides the look, default camera and default ratio.', default: 'ugc' },
      camera: { type: 'string', enum: Object.keys(CAMERAS), description: 'Camera move preset. Defaults to the mode camera.' },
      subject: { type: 'string', description: 'Who or what is on screen. Required when reference_count is 0.' },
      action: { type: 'string', description: 'What happens on screen. Required when reference_count is 0.' },
      context: { type: 'string', description: 'Setting / location.' },
      style: { type: 'string', description: 'Extra look added after the mode style. Phrase positively.' },
      product: { type: 'string', description: 'Product to feature; used in the keyframe and to name the reference image.' },
      dialogue: {
        anyOf: [dialogueEntry, { type: 'array', items: dialogueEntry }],
        description: 'Spoken line(s). Needed for UGC/review modes, otherwise the presenter stays silent.',
      },
      sfx: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Sound effect(s), e.g. "a cap clicks open".' },
      ambient: { type: 'string', description: 'Ambient noise, e.g. "quiet morning birdsong".' },
      beats: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            start: { type: 'number', description: 'Start second.' },
            end: { type: 'number', description: 'End second, within the clip duration.' },
            shot: { type: 'string', description: 'Shot description for this beat.' },
          },
          required: ['start', 'end', 'shot'],
        },
        description: 'Optional timed shots, rendered as [00:00-00:02] lines.',
      },
      reference_count: { type: 'integer', minimum: 0, description: 'Number of reference / start-frame images that will be attached to flow_generate_video.', default: 0 },
      model: { type: 'string', enum: Object.keys(MODEL_CAPABILITIES), description: 'Video model.', default: DEFAULT_MODEL },
      ratio: { type: 'string', enum: VIDEO_RATIOS, description: 'Aspect ratio. Defaults to the mode ratio.' },
      duration: {
        anyOf: [{ type: 'number' }, { type: 'string' }],
        description: 'Seconds, as 8, "8" or "8s". Must be supported by the model (Veo 3.1 - Lite: 8 only).',
        default: DEFAULT_DURATION,
      },
    },
  },
};

export function handleCompileVideoPrompt(args = {}) {
  return compileVideoPrompt(args);
}
