import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  loadCharacterFile,
  validateCharacterJson,
  checkCharacterCost,
  classifyCharactersView,
} from '../src/characters/character-rules.js';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-characters-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function writeJson(name, data) {
  const file = path.join(scratch, name);
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
  return file;
}

const exists = (p) => fs.existsSync(p);

// ─── Character JSON for flow_import_character ──────────────────────────────

test('a character JSON with name, description and image_path loads with the image resolved next to it', () => {
  fs.writeFileSync(path.join(scratch, 'ref.png'), 'png');
  const file = writeJson('bot.json', { name: 'Audit Bot', description: 'a tin robot', image_path: 'ref.png' });
  assert.deepEqual(loadCharacterFile(file), {
    name: 'Audit Bot',
    description: 'a tin robot',
    referenceImages: [path.join(scratch, 'ref.png')],
  });
});

test('reference_images wins over image_path and keeps absolute paths', () => {
  const abs = path.join(scratch, 'abs.png');
  fs.writeFileSync(abs, 'png');
  fs.writeFileSync(path.join(scratch, 'rel.png'), 'png');
  const out = validateCharacterJson(
    { name: 'A', description: 'b', reference_images: [abs, 'rel.png'], image_path: 'ignored.png' },
    { baseDir: scratch, exists },
  );
  assert.deepEqual(out.referenceImages, [abs, path.join(scratch, 'rel.png')]);
});

test('a character with no images loads with an empty list', () => {
  const out = validateCharacterJson({ name: ' A ', description: ' b ' }, { baseDir: scratch, exists });
  assert.deepEqual(out, { name: 'A', description: 'b', referenceImages: [] });
});

test('a missing file is INVALID_PARAMS naming the path', () => {
  const missing = path.join(scratch, 'nope.json');
  assert.throws(() => loadCharacterFile(missing), (err) => {
    assert.equal(err.code, 'INVALID_PARAMS');
    assert.match(err.message, /not found/);
    assert.ok(err.message.includes(missing));
    return true;
  });
});

test('an empty file_path is INVALID_PARAMS', () => {
  assert.throws(() => loadCharacterFile(''), (err) => err.code === 'INVALID_PARAMS' && /file_path/.test(err.message));
});

test('a file that is not JSON is INVALID_PARAMS', () => {
  const file = writeJson('broken.json', '{ name: oops');
  assert.throws(() => loadCharacterFile(file), (err) => err.code === 'INVALID_PARAMS' && /not valid JSON/.test(err.message));
});

test('a JSON array or a missing name/description is INVALID_PARAMS listing every problem', () => {
  assert.throws(() => validateCharacterJson([], { baseDir: scratch, exists }),
    (err) => err.code === 'INVALID_PARAMS' && /JSON object/.test(err.message));
  assert.throws(() => validateCharacterJson({ description: 7 }, { baseDir: scratch, exists }), (err) => {
    assert.equal(err.code, 'INVALID_PARAMS');
    assert.match(err.message, /"name"/);
    assert.match(err.message, /"description"/);
    return true;
  });
});

test('a referenced image that does not exist is INVALID_PARAMS naming it', () => {
  assert.throws(
    () => validateCharacterJson({ name: 'A', description: 'b', image_path: 'gone.png' }, { baseDir: scratch, exists }),
    (err) => err.code === 'INVALID_PARAMS' && err.message.includes(path.join(scratch, 'gone.png')),
  );
  assert.throws(
    () => validateCharacterJson({ name: 'A', description: 'b', reference_images: 'x.png' }, { baseDir: scratch, exists }),
    (err) => err.code === 'INVALID_PARAMS' && /reference_images/.test(err.message),
  );
});

// ─── Cost check before submitting a character ──────────────────────────────

test('an image model with no credit text is free', () => {
  assert.deepEqual(
    checkCharacterCost({ modelText: '🍌 Nano Banana 2.1arrow_drop_down', pageText: 'Describe tu personaje… add arrow_forward' }),
    { free: true, model: 'Nano Banana 2.1', credits: 0, reason: null },
  );
});

test('a credit estimate above zero is not free, whatever the model', () => {
  const out = checkCharacterCost({ modelText: '🍌 Nano Banana Pro', pageText: 'La generación usará 20 créditos' });
  assert.equal(out.free, false);
  assert.equal(out.credits, 20);
  assert.match(out.reason, /20 credits/);
});

test('an estimate of zero credits is free', () => {
  const out = checkCharacterCost({ modelText: 'Nano Banana 2 Lite', pageText: 'usará 0 créditos' });
  assert.equal(out.free, true);
  assert.equal(out.credits, 0);
});

test('a video model is a paid model even with no estimate shown', () => {
  const out = checkCharacterCost({ modelText: 'pen_magicOmni 1.1 Flash', pageText: '' });
  assert.equal(out.free, false);
  assert.equal(out.model, 'Omni 1.1 Flash');
  assert.match(out.reason, /not an image model/);
});

test('an unreadable model is not assumed free', () => {
  const out = checkCharacterCost({ modelText: '', pageText: '' });
  assert.equal(out.free, false);
  assert.match(out.reason, /could not read/i);
});

// ─── Which characters view Flow showed ─────────────────────────────────────

test('the characters filter on the project grid is the list view', () => {
  assert.equal(classifyCharactersView({ url: 'https://flow.google.com/project/abc', filterActive: true, onCreateForm: false }), 'characters_filter');
});

test('a project with no characters lands on the new character form', () => {
  assert.equal(classifyCharactersView({ url: 'https://flow.google.com/project/abc/character', filterActive: false, onCreateForm: true }), 'new_character_form');
});

test('a 404 or an unchanged page is never reported as opened', () => {
  assert.equal(classifyCharactersView({ url: 'https://flow.google.com/404', filterActive: false, onCreateForm: false }), 'not_found');
  assert.equal(classifyCharactersView({ url: 'https://flow.google.com/project/abc/characters', filterActive: false, onCreateForm: false }), 'unknown');
  assert.equal(classifyCharactersView({ url: 'https://flow.google.com/project/abc', filterActive: false, onCreateForm: false }), 'unknown');
});
