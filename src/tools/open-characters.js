import { getPage } from '../browser/connect.js';
import { takeScreenshot } from '../utils/screenshots.js';
import { ensureProjectInContext } from '../navigation/project-navigator.js';
import { listProjectCharacters } from '../characters/character-ui.js';

/**
 * flow_open_characters: open the project's characters (the sidebar
 * "Personajes" filter of the project grid) and return their names. A project
 * with no characters opens Flow's new character form instead, reported as
 * view "new_character_form". A 404 or an unchanged page is an error.
 */
export async function handleOpenCharacters(args = {}) {
  const page = getPage();

  await ensureProjectInContext(page, {
    name: args.project_name,
    campaign: args.campaign,
  });

  const { view, url, characters } = await listProjectCharacters(page);

  return {
    status: 'opened',
    view,
    url,
    characters,
    count: characters.length,
    message: view === 'new_character_form'
      ? 'The project has no characters; Flow opened its new character form.'
      : `The project has ${characters.length} character(s).`,
    screenshot: await takeScreenshot(page, 'characters-view'),
  };
}
