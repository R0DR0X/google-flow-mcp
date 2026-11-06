import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneNameFromArgs, isSceneUrl } from '../src/characters/scene-rules.js';

test('an explicit scene name is used as given, trimmed', () => {
  assert.equal(sceneNameFromArgs({ name: '  Kitchen opening  ', prompt: 'ignored' }), 'Kitchen opening');
});

test('without a name the scene is named after the prompt', () => {
  assert.equal(sceneNameFromArgs({ prompt: 'A robot waves\nin a kitchen' }), 'A robot waves in a kitchen');
});

test('a long prompt is cut on a word boundary at 60 characters', () => {
  const prompt = 'A small friendly tin robot with round blue eyes waves hello to the camera in a sunny kitchen';
  const name = sceneNameFromArgs({ prompt });
  assert.ok(name.length <= 60, name);
  assert.ok(prompt.startsWith(name), name);
  assert.ok(!name.endsWith(' '), name);
  assert.equal(name, 'A small friendly tin robot with round blue eyes waves hello');
});

test('neither name nor prompt is INVALID_PARAMS', () => {
  assert.throws(() => sceneNameFromArgs({}), (err) => err.code === 'INVALID_PARAMS' && /name or prompt/.test(err.message));
  assert.throws(() => sceneNameFromArgs({ name: '  ', prompt: '\n' }), (err) => err.code === 'INVALID_PARAMS');
});

test('a scene URL is /project/<id>/scene/<sceneId> and nothing else', () => {
  assert.equal(isSceneUrl('https://flow.google.com/project/50fe/scene/fb27-44'), true);
  assert.equal(isSceneUrl('https://flow.google.com/project/50fe'), false);
  assert.equal(isSceneUrl('https://flow.google.com/project/50fe/character/0d76'), false);
  assert.equal(isSceneUrl('https://flow.google.com/404'), false);
});
