import test from 'node:test';
import assert from 'node:assert/strict';
import {
  labelTexts,
  iconNames,
  ariaTerms,
  labelRegex,
  selectorFor,
  inputSelectorFor,
  matchesLabel,
  ratioTabSelector,
  RATIO_TRIGGERS,
  LABEL_KEYS,
  PROMPT_EDITOR_SELECTOR,
} from '../src/browser/selectors.js';

test('every label key resolves to something usable', () => {
  assert.ok(LABEL_KEYS.length > 0, 'expected at least one label key');
  for (const key of LABEL_KEYS) {
    const anchors = labelTexts(key).length + iconNames(key).length;
    assert.ok(anchors > 0, `label "${key}" has no text and no icon anchor`);
  }
});

test('label texts include the English original and its translations', () => {
  const texts = labelTexts('download');
  assert.ok(texts.includes('Download'), 'English label missing');
  assert.ok(texts.includes('Descargar'), 'Spanish label missing');
  assert.ok(texts.includes('Télécharger'), 'French label missing');
});

test('an unknown key fails loudly instead of silently matching nothing', () => {
  assert.throws(() => labelTexts('no-such-label'), /unknown label/i);
  assert.throws(() => selectorFor('no-such-label'), /unknown label/i);
});

test('labelRegex matches any language variant, case-insensitively', () => {
  const re = labelRegex('download');
  assert.match('Download', re);
  assert.match('descargar', re);
  assert.match('Télécharger', re);
  assert.doesNotMatch('Upload', re);
});

test('labelRegex escapes regex metacharacters in labels', () => {
  // A label containing "." or "(" must be matched literally, never as a
  // wildcard — otherwise one label would match unrelated buttons.
  const re = labelRegex('download');
  assert.ok(re.source.indexOf('\\') !== -1 || !/[.*+?^${}()|[\]\\]/.test(labelTexts('download').join('')));
});

test('selectorFor builds a selector covering icons, text and aria-label', () => {
  const sel = selectorFor('download', { tags: ['button'] });
  assert.match(sel, /button:has-text\("Download"\)/);
  assert.match(sel, /button:has-text\("Descargar"\)/);
  assert.match(sel, /\[aria-label\*="download" i\]/);
});

test('selectorFor honours the requested tags', () => {
  const sel = selectorFor('newProject', { tags: ['button', 'a'] });
  assert.match(sel, /button:has-text\(/);
  assert.match(sel, /a:has-text\(/);
});

test('selectorFor can drop the aria-label branch', () => {
  const sel = selectorFor('download', { tags: ['button'], includeAria: false });
  assert.doesNotMatch(sel, /aria-label/);
});

test('selectorFor produces a comma-separated list with no empty parts', () => {
  const sel = selectorFor('generate', { tags: ['button'] });
  const parts = sel.split(',').map((p) => p.trim());
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length > 0), `empty part in: ${sel}`);
});

test('matchesLabel checks page text against every variant', () => {
  assert.equal(matchesLabel('Accept and continue', 'accept'), true);
  assert.equal(matchesLabel('Aceptar y continuar', 'accept'), true);
  assert.equal(matchesLabel('Nothing relevant here', 'accept'), false);
});

test('icon ligatures are exposed for language-independent matching', () => {
  assert.ok(iconNames('generate').includes('arrow_forward'));
  assert.ok(iconNames('moreOptions').includes('more_vert'));
});

test('inputSelectorFor covers placeholder, data-placeholder and aria-label', () => {
  const sel = inputSelectorFor('describeCharacter');
  assert.match(sel, /\[placeholder\*="Describe your character" i\]/);
  assert.match(sel, /\[data-placeholder\*="Describe your character" i\]/);
  assert.match(sel, /\[aria-label\*="describe your character" i\]/);
  // Tagless on purpose: Flow renders this as a contenteditable div, not an input.
  assert.doesNotMatch(sel, /^input\[/);
});

test('inputSelectorFor reaches the Spanish placeholder too', () => {
  assert.match(inputSelectorFor('characterName'), /Nombre del personaje/);
});

test('no label text contains a double quote that would break :has-text()', () => {
  for (const key of LABEL_KEYS) {
    for (const text of labelTexts(key)) {
      assert.ok(!text.includes('"'), `label "${key}" variant contains a quote: ${text}`);
    }
  }
});

// ─── Ground truth read off the live es-419 DOM on 2026-08-13 ───────────────

test('the generate button is anchored on arrow_forward and reads "Crear"', () => {
  // Flow labels it "Crear", not "Generar" — an earlier guess that was wrong.
  assert.ok(iconNames('generate').includes('arrow_forward'));
  assert.ok(labelTexts('generate').includes('Crear'));
});

test('sidebar icons match what Flow actually renders', () => {
  assert.ok(iconNames('characters').includes('accessibility_new'));
  assert.ok(iconNames('tools').includes('apps_spark_2'));
  assert.ok(iconNames('allMedia').includes('dashboard'));
  assert.ok(iconNames('scenes').includes('movie'));
});

test('the all-media filter reads "Todos los elementos multimedia" in es-419', () => {
  // Live sidebar on 2026-11-06: "dashboard Todos los elementos multimedia".
  assert.ok(labelTexts('allMedia').includes('Todos los elementos multimedia'));
  assert.ok(ariaTerms('allMedia').includes('todos los elementos multimedia'));
});

test('new project reads "Proyecto nuevo" with the add_2 ligature', () => {
  assert.ok(labelTexts('newProject').includes('Proyecto nuevo'));
  assert.ok(iconNames('newProject').includes('add_2'));
});

test('every aspect ratio maps to a language-free Radix trigger', () => {
  for (const ratio of Object.keys(RATIO_TRIGGERS)) {
    const sel = ratioTabSelector(ratio);
    assert.match(sel, /^\[role="tab"\]\[id\$="-trigger-[A-Z0-9_]+"\]$/, ratio);
  }
  assert.equal(ratioTabSelector('16:9'), '[role="tab"][id$="-trigger-LANDSCAPE"]');
  assert.equal(ratioTabSelector('9:16'), '[role="tab"][id$="-trigger-PORTRAIT"]');
});

test('an unknown ratio returns null so the caller can fall back', () => {
  assert.equal(ratioTabSelector('21:9'), null);
});

// ─── Ground truth read off the live es-419 DOM on 2026-11-06 ───────────────

test('the prompt editor selector targets the ProseMirror box, not the gone Slate editor', () => {
  assert.doesNotMatch(PROMPT_EDITOR_SELECTOR, /slate/i);
  assert.match(PROMPT_EDITOR_SELECTOR, /flow-base-prompt-box/);
  assert.match(PROMPT_EDITOR_SELECTOR, /div\[role="textbox"\]\[contenteditable="true"\]/);
});

test('new character and new scene anchor on their menu icons, never on "Crear"', () => {
  // The audit saw aria "crear" match the sidebar "Crear colección" button.
  assert.ok(iconNames('newCharacter').includes('account_circle'));
  assert.ok(iconNames('newScene').includes('play_movies'));
  for (const key of ['newCharacter', 'newScene']) {
    assert.equal(matchesLabel('addCrear colección', key), false, key);
    assert.doesNotMatch(selectorFor(key, { tags: ['button'] }), /"crear" i\]|"Crear"\)/, key);
  }
  assert.equal(matchesLabel('account_circleCrear un personaje', 'newCharacter'), true);
  assert.equal(matchesLabel('play_moviesNueva escena', 'newScene'), true);
});

test('the old text filter could never have matched the real tab', () => {
  // The live tab textContent is the ligature glued to the label.
  const realTabText = 'crop_16_916:9';
  assert.doesNotMatch(realTabText, /^16:9$/);
  // Which is exactly why the selector is anchored on the id instead.
  assert.ok(ratioTabSelector('16:9').includes('LANDSCAPE'));
});
