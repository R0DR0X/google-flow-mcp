import { logger } from '../utils/logger.js';
import { loadCharacterFile } from '../characters/character-rules.js';
import { handleCreateCharacter } from './create-character.js';

/**
 * flow_import_character: read a character JSON and create it through the same
 * flow as flow_create_character.
 *
 * {
 *   "name": "Character Name",
 *   "description": "Character description/prompt",
 *   "image_path": "ref.png"            // or "reference_images": ["…"]
 * }
 * Image paths may be absolute or relative to the JSON file's directory. A
 * missing or invalid file fails with INVALID_PARAMS before Flow is touched.
 */
export async function handleImportCharacter(args = {}) {
  const character = loadCharacterFile(args.file_path);
  logger.info('Importing character from file', { name: character.name, file: args.file_path });

  const result = await handleCreateCharacter({
    name: character.name,
    description: character.description,
    reference_images: character.referenceImages,
    auto_confirm: args.auto_confirm,
    project_name: args.project_name,
    campaign: args.campaign,
  });
  return { ...result, imported_from: args.file_path };
}
