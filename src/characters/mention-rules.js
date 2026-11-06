/**
 * Pure rules for Flow's "@" reference picker (flow-add-menu-popover-content).
 *
 * Each row is <button role="option"> holding
 *   <span class="asset-title">Audit Bot</span><span class="type-subtitle">Carácter</span>
 * (live es-419 DOM, 2026-11-06). Its textContent glues the two together, and
 * older reads also picked up the thumbnail's icon ligature
 * ("accessibility_newAudit BotCarácter").
 */

// Localized type labels → a language-free type.
const TYPE_LABELS = {
  image: ['Imagen', 'Image', 'Imagem', 'Imágenes', 'Images'],
  character: ['Carácter', 'Personaje', 'Character', 'Personnage', 'Personagem'],
  video: ['Video', 'Vídeo', 'Vidéo', 'Videos'],
  scene: ['Escena', 'Scene', 'Scène', 'Cena'],
  avatar: ['Avatar'],
  upload: ['Carga', 'Cargas', 'Upload', 'Uploads', 'Importation', 'Upload de arquivo'],
  voice: ['Voz', 'Voice', 'Voix'],
};

const LABEL_TO_TYPE = new Map(
  Object.entries(TYPE_LABELS).flatMap(([type, labels]) => labels.map((l) => [l.toLowerCase(), type])),
);
// Longest first, so "Imágenes" is stripped before "Image" could be.
const ALL_LABELS = [...LABEL_TO_TYPE.keys()].sort((a, b) => b.length - a.length);

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function typeOf(label) {
  return LABEL_TO_TYPE.get(squash(label).toLowerCase()) || 'unknown';
}

/**
 * The clean name and type of one picker row.
 * @param {{title?: string, subtitle?: string, text?: string}} row - title and
 *   subtitle from their spans; text is the row's textContent, used only when
 *   the spans are missing
 * @returns {{name: string, type: string, type_label: string}}
 */
export function cleanMentionOption({ title, subtitle, text } = {}) {
  if (title !== undefined || subtitle !== undefined) {
    const label = squash(subtitle);
    return { name: squash(title), type: typeOf(label), type_label: label };
  }

  let raw = squash(text)
    // A leading Material Symbols ligature glued to the title.
    .replace(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?=\S)/, '');
  let label = '';
  const lower = raw.toLowerCase();
  const found = ALL_LABELS.find((l) => lower.length > l.length && lower.endsWith(l));
  if (found) {
    label = raw.slice(raw.length - found.length);
    raw = raw.slice(0, raw.length - found.length);
  }
  return { name: squash(raw), type: typeOf(label), type_label: label };
}

/**
 * Whether Flow's "@" picker is open. Only the picker's own visibility counts:
 * the header search box ("Buscar") is always on screen and once fooled the
 * old check. A visible picker must also show its search box or a row.
 */
export function isMentionPickerOpen({ pickerVisible, optionCount = 0, searchInPicker = false }) {
  return !!pickerVisible && (searchInPicker || optionCount > 0);
}

const TRUNCATION_RE = /(?:\.\.\.|…)$/;

/**
 * Index of the row whose title is `name` (case and spacing aside). A title
 * Flow truncated ("Cat wearing space suit fl...") matches when it is the only
 * row whose prefix fits. Never falls back to another row: -1 when nothing fits.
 */
export function findMentionRow(titles, name) {
  const want = squash(name).toLowerCase();
  if (!want) return -1;
  const norm = titles.map((t) => squash(t).toLowerCase());

  const exact = norm.indexOf(want);
  if (exact !== -1) return exact;

  const prefixed = norm
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => TRUNCATION_RE.test(t))
    .filter(({ t }) => {
      const prefix = t.replace(TRUNCATION_RE, '').trim();
      return prefix.length > 0 && want.startsWith(prefix);
    });
  return prefixed.length === 1 ? prefixed[0].i : -1;
}

/**
 * What to type to open the picker after `text`: Flow only treats "@" as a
 * trigger at the start of a word ("warm light@" stays plain text).
 */
export function mentionTriggerText(text) {
  const t = String(text || '');
  return t === '' || /\s$/.test(t) ? '@' : ' @';
}

/**
 * How many characters at the end of `after` are the trigger typed onto
 * `before` (" @", "@" or the space alone), so exactly those can be removed.
 * 0 when the prompt changed in any other way: then nothing is touched.
 */
export function addedTrailingChars(before, after) {
  const b = String(before || '').replace(/\n$/, '');
  const a = String(after || '').replace(/\n$/, '');
  if (!a.startsWith(b)) return 0;
  const extra = a.slice(b.length);
  return /^ ?@?$/.test(extra) ? extra.length : 0;
}
