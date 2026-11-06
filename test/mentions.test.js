import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanMentionOption,
  isMentionPickerOpen,
  findMentionRow,
  mentionTriggerText,
  addedTrailingChars,
} from '../src/characters/mention-rules.js';

// Rows as read off the live es-419 "@" picker on 2026-11-06:
// <span class="asset-title">Audit Bot</span><span class="type-subtitle">Carácter</span>

test('a row with title and subtitle gives the clean name and its type', () => {
  assert.deepEqual(cleanMentionOption({ title: 'Audit Bot', subtitle: 'Carácter' }),
    { name: 'Audit Bot', type: 'character', type_label: 'Carácter' });
  assert.deepEqual(cleanMentionOption({ title: ' Ceramic coffee mug on table ', subtitle: 'Imagen' }),
    { name: 'Ceramic coffee mug on table', type: 'image', type_label: 'Imagen' });
});

test('raw row text loses the icon ligature and the localized type label', () => {
  // The exact strings the audit got back from the old code.
  assert.deepEqual(cleanMentionOption({ text: 'accessibility_newAudit BotCarácter' }),
    { name: 'Audit Bot', type: 'character', type_label: 'Carácter' });
  assert.deepEqual(cleanMentionOption({ text: 'Ceramic coffee mug on tableImagen' }),
    { name: 'Ceramic coffee mug on table', type: 'image', type_label: 'Imagen' });
  assert.deepEqual(cleanMentionOption({ text: 'flow-1793991157966-0.jpgImagen' }),
    { name: 'flow-1793991157966-0.jpg', type: 'image', type_label: 'Imagen' });
});

test('English, video, upload and unknown types are mapped', () => {
  assert.equal(cleanMentionOption({ title: 'Bob', subtitle: 'Character' }).type, 'character');
  assert.equal(cleanMentionOption({ title: 'Clip', subtitle: 'Video' }).type, 'video');
  assert.equal(cleanMentionOption({ title: 'x.jpg', subtitle: 'Carga' }).type, 'upload');
  assert.equal(cleanMentionOption({ title: 'Me', subtitle: 'Avatar' }).type, 'avatar');
  assert.deepEqual(cleanMentionOption({ title: 'Thing', subtitle: 'Cosa' }), { name: 'Thing', type: 'unknown', type_label: 'Cosa' });
});

test('an empty row yields no name', () => {
  assert.equal(cleanMentionOption({ title: '', subtitle: 'Imagen' }).name, '');
  assert.equal(cleanMentionOption({}).name, '');
});

test('the picker counts as open only when Flow\'s picker itself is visible', () => {
  // The audit's false positive: the header "Buscar" input is always visible.
  assert.equal(isMentionPickerOpen({ pickerVisible: false, optionCount: 0, searchInPicker: false, headerSearchVisible: true }), false);
  assert.equal(isMentionPickerOpen({ pickerVisible: false, optionCount: 3, searchInPicker: true }), false);
  assert.equal(isMentionPickerOpen({ pickerVisible: true, optionCount: 2, searchInPicker: true }), true);
  assert.equal(isMentionPickerOpen({ pickerVisible: true, optionCount: 0, searchInPicker: true }), true);
  assert.equal(isMentionPickerOpen({ pickerVisible: true, optionCount: 0, searchInPicker: false }), false);
});

test('a mention row is picked by exact name, case and spacing aside', () => {
  const titles = ['flow-1.jpg', 'Audit Bot', 'Audit Bot 2'];
  assert.equal(findMentionRow(titles, 'Audit Bot'), 1);
  assert.equal(findMentionRow(titles, '  audit   bot '), 1);
  assert.equal(findMentionRow(titles, 'Audit Bot 2'), 2);
});

test('a truncated title matches only when it is the one row with that prefix', () => {
  assert.equal(findMentionRow(['Cat wearing space suit fl...', 'Dog'], 'Cat wearing space suit floating'), 0);
  assert.equal(findMentionRow(['Cat wearing…', 'Cat wearing hat…'], 'Cat wearing space suit'), 0);
  assert.equal(findMentionRow(['Cat wea...', 'Cat wear...'], 'Cat wearing'), -1);
});

test('no match never falls back to the first row', () => {
  assert.equal(findMentionRow(['Audit Bot', 'Mug'], 'Robot'), -1);
  assert.equal(findMentionRow([], 'Robot'), -1);
  assert.equal(findMentionRow(['Audit Bot'], ''), -1);
});

// Live 2026-11-06: "...warm light@" never opened the picker; Flow needs the
// "@" to start a word.
test('the "@" trigger starts a new word', () => {
  assert.equal(mentionTriggerText('The robot waves, warm light'), ' @');
  assert.equal(mentionTriggerText('The robot waves '), '@');
  assert.equal(mentionTriggerText('The robot waves\n'), '@');
  assert.equal(mentionTriggerText(''), '@');
  assert.equal(mentionTriggerText('\n'), '@');
});

test('only the characters typed for the trigger are counted for removal', () => {
  assert.equal(addedTrailingChars('warm light', 'warm light @'), 2);
  assert.equal(addedTrailingChars('warm light', 'warm light@'), 1);
  assert.equal(addedTrailingChars('warm light', 'warm light '), 1);
  assert.equal(addedTrailingChars('warm light', 'warm light'), 0);
  // ProseMirror reports an empty doc as "\n".
  assert.equal(addedTrailingChars('\n', '@\n'), 1);
  // Anything else changed: touch nothing.
  assert.equal(addedTrailingChars('warm light', 'warm lig'), 0);
  assert.equal(addedTrailingChars('warm light', 'warm light Audit Bot '), 0);
  assert.equal(addedTrailingChars('warm light', 'other text @'), 0);
});
