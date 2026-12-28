// What the page says about the face of a scene, and which buttons a take has.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { faceSentence, takeInUseSentence, useChoices } from './page/recording/face-sentences.ts';
import type { SceneView, TakeView } from './script-types.ts';

const filmed: TakeView = { number: 2, url: '/files/2', seconds: 4, inUse: false, forTheseWords: true, origin: 'recorded', video: { url: '/files/v', width: 1280, height: 720 } };
const voice: TakeView = { ...filmed, number: 1, video: null };
const textsOf = (take: TakeView, face: SceneView['face'] = 'none', isAudioOutdated = false, canRecord = true): string[] =>
  useChoices({ canRecord, face, isAudioOutdated }, take).map(({ text }) => text);

test('a take with a face can be used with it or for its voice only', () => {
  assert.deepEqual(textsOf(voice), ['Use this take']);
  assert.deepEqual(textsOf(filmed), ['Use with my face', 'Use voice only']);
  assert.deepEqual(useChoices({ canRecord: true, face: 'none', isAudioOutdated: false }, filmed).map(({ showFace }) => showFace), [true, false]);
  assert.deepEqual(textsOf({ ...filmed, forTheseWords: false }), ['Use with my face although the words have changed', 'Use voice only although the words have changed']);
  assert.deepEqual(textsOf(filmed, 'none', false, false), []);
});

test('a take in use offers only what would change something', () => {
  assert.deepEqual(textsOf({ ...voice, inUse: true }), []);
  assert.deepEqual(textsOf({ ...filmed, inUse: true }, 'shown'), ['Use voice only']);
  assert.deepEqual(textsOf({ ...filmed, inUse: true }, 'none'), ['Use with my face']);
  // It was accepted for the other words already.
  assert.deepEqual(textsOf({ ...filmed, inUse: true, forTheseWords: false }, 'shown'), ['Use voice only']);
  // The words have changed since it was put in use: using it again accepts them.
  assert.deepEqual(textsOf({ ...voice, inUse: true, forTheseWords: false }, 'none', true), ['Use this take although the words have changed']);
  assert.equal(textsOf({ ...filmed, inUse: true, forTheseWords: false }, 'shown', true).length, 2);
});

test('a scene says whether its face is shown, and why not', () => {
  const sentence = (face: SceneView['face'], takes: TakeView[], problem: string | null = null) => faceSentence({ face, takes, isAudioOutdated: false }, problem);
  assert.equal(sentence('none', [voice]), null);
  assert.equal(sentence('shown', [filmed]), 'The video shows your face in this scene.');
  assert.match(sentence('other_audio', [filmed]) ?? '', /not shown.*another sound.*lips/);
  assert.match(sentence('none', [{ ...filmed, inUse: true }]) ?? '', /not shown.*only the voice/);
  assert.match(sentence('none', [filmed, { ...voice, inUse: true }]) ?? '', /not shown.*no take with your face is in use/);
  assert.match(sentence('none', [{ ...filmed, inUse: true }], 'Broken.') ?? '', /not shown.*“Your face in the video”/);
});

test('a face recorded for earlier words is not said to be shown', () => {
  const sentence = faceSentence({ face: 'shown', takes: [{ ...filmed, inUse: true, forTheseWords: false }], isAudioOutdated: true }, null);
  assert.equal(sentence, 'Your face is not shown in this scene: the recording was made for earlier words, and the video cannot use it.');
});

test('after a take was put in use the page says what the scene has now', () => {
  const view = (face: SceneView['face']) => ({ scenes: [{ id: 'scn_01', face, takes: [filmed, voice] }] });
  assert.equal(takeInUseSentence(view('none'), 'scn_01', 1, []), 'Take 1 is the audio of its scene now.');
  assert.equal(takeInUseSentence(view('shown'), 'scn_01', 2, []), 'Take 2 is the audio of its scene now, and your face is shown.');
  assert.equal(takeInUseSentence(view('none'), 'scn_01', 2, ['The file is gone.']), 'Take 2 is the audio of its scene now, without your face. The file is gone.');
});
