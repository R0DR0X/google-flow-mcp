import fs from 'fs';
import path from 'path';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { parseCreditEstimate, modelNameFromButton, stripLeadingIcon } from '../video/video-state.js';

/**
 * Pure rules for Flow characters: the import file, the cost check before a
 * character is submitted, and which view the characters section showed.
 * The browser side lives in character-ui.js.
 */

const invalid = (message, details = {}) => new FlowError(ErrorCodes.INVALID_PARAMS, message, details);

const isText = (value) => typeof value === 'string' && value.trim().length > 0;

/**
 * Check a parsed character JSON and resolve its image paths.
 *
 * Shape: { "name": "…", "description": "…", "image_path": "ref.png" } or
 * "reference_images": ["…"] (which wins). Relative image paths are resolved
 * against baseDir, the JSON file's directory.
 *
 * @param {unknown} data
 * @param {{baseDir: string, exists: (p: string) => boolean}} options
 * @returns {{name: string, description: string, referenceImages: string[]}}
 */
export function validateCharacterJson(data, { baseDir, exists }) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw invalid('The character file must hold a JSON object with "name" and "description".');
  }

  const problems = [];
  if (!isText(data.name)) problems.push('"name" must be a non-empty string');
  if (!isText(data.description)) problems.push('"description" must be a non-empty string');

  let images = [];
  if (data.reference_images !== undefined) {
    if (!Array.isArray(data.reference_images) || data.reference_images.some((p) => !isText(p))) {
      problems.push('"reference_images" must be an array of image paths');
    } else {
      images = data.reference_images;
    }
  } else if (data.image_path !== undefined) {
    if (!isText(data.image_path)) problems.push('"image_path" must be an image path');
    else images = [data.image_path];
  }

  if (problems.length > 0) {
    throw invalid(`Invalid character file: ${problems.join('; ')}.`, { problems });
  }

  const referenceImages = images.map((p) => (path.isAbsolute(p.trim()) ? p.trim() : path.join(baseDir, p.trim())));
  const missing = referenceImages.filter((p) => !exists(p));
  if (missing.length > 0) {
    throw invalid(`Reference image(s) in the character file not found: ${missing.join(', ')}`, { missing });
  }

  return { name: data.name.trim(), description: data.description.trim(), referenceImages };
}

/**
 * Read and check a character JSON file for flow_import_character.
 * Every problem is INVALID_PARAMS, raised before the browser is touched.
 */
export function loadCharacterFile(filePath) {
  if (!isText(filePath)) throw invalid('file_path is required to import a character.');
  const resolved = path.resolve(filePath.trim());
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw invalid(`Character file not found: ${resolved}`, { file_path: resolved });
  }

  let data;
  try {
    data = JSON.parse(fs.readFileSync(resolved, 'utf-8'));
  } catch {
    // The parser's message quotes the file, which may not be a character at all.
    throw invalid('Character file is not valid JSON.', { file_path: resolved });
  }
  return validateCharacterJson(data, { baseDir: path.dirname(resolved), exists: (p) => fs.existsSync(p) });
}

// Flow's character form offers image models only (Nano Banana, seen
// 2026-11-06); image generation does not draw on the credit pool.
const IMAGE_MODEL_RE = /\b(nano banana|imagen)\b/i;

/**
 * Decide whether submitting the character form is free.
 *
 * Free means: Flow shows no credit estimate above zero, and the selected
 * model is an image model. Anything else (a credit estimate, a video model,
 * a model that could not be read) is treated as paid.
 *
 * @param {{modelText: string, pageText: string}} shown - the model button's
 *   text and the text around the form (prompt box, dialogs)
 * @returns {{free: boolean, model: string, credits: number|null, reason: string|null}}
 */
export function checkCharacterCost({ modelText, pageText }) {
  const model = stripLeadingIcon(modelNameFromButton(modelText));
  const estimate = parseCreditEstimate(pageText);
  if (estimate !== null && estimate > 0) {
    return { free: false, model, credits: estimate, reason: `Flow shows a cost of ${estimate} credits.` };
  }
  if (!model) {
    return { free: false, model, credits: estimate, reason: 'Could not read the selected model.' };
  }
  if (!IMAGE_MODEL_RE.test(model)) {
    return { free: false, model, credits: estimate, reason: `"${model}" is not an image model and may cost credits.` };
  }
  return { free: true, model, credits: 0, reason: null };
}

/**
 * Which view the "Characters" sidebar entry led to.
 * - characters_filter: the project grid filtered to characters
 * - new_character_form: a project with no characters opens the form
 * - not_found: Flow's 404
 * - unknown: anything else, including a page that did not change
 */
export function classifyCharactersView({ url, filterActive, onCreateForm }) {
  let pathname = '';
  try {
    pathname = new URL(url).pathname;
  } catch {
    return 'unknown';
  }
  if (/^\/404\b/.test(pathname)) return 'not_found';
  if (onCreateForm && /^\/project\/[^/]+\/character\/?$/.test(pathname)) return 'new_character_form';
  if (filterActive && /^\/project\/[^/]+\/?$/.test(pathname)) return 'characters_filter';
  return 'unknown';
}
