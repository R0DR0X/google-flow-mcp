import { FlowError, ErrorCodes } from '../utils/errors.js';

/**
 * Pure rules for Flow scenes. A scene is a named video timeline
 * (/project/<id>/scene/<sceneId>); see scene-ui.js for the browser side.
 */

const SCENE_NAME_MAX = 60;

/**
 * The name to give a new scene: `name` when given, else the prompt squashed
 * onto one line and cut on a word boundary.
 */
export function sceneNameFromArgs({ name, prompt } = {}) {
  const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const explicit = squash(name);
  if (explicit) return explicit;

  const text = squash(prompt);
  if (!text) {
    throw new FlowError(ErrorCodes.INVALID_PARAMS, 'flow_create_scene needs a name or prompt for the scene.');
  }
  if (text.length <= SCENE_NAME_MAX) return text;
  const cut = text.slice(0, SCENE_NAME_MAX + 1);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : text.slice(0, SCENE_NAME_MAX)).trim();
}

/** True for a scene editor URL, /project/<id>/scene/<sceneId>. */
export function isSceneUrl(url) {
  try {
    return /^\/project\/[^/]+\/scene\/[^/]+\/?$/.test(new URL(url).pathname);
  } catch {
    return false;
  }
}
