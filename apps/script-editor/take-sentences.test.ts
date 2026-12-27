// What the teleprompter says about the microphone and about a take.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SavedTake } from './page/recording/take-flow.ts';
import { microphoneProblem, saveProblem, takeSentence, whyNotRecorded } from './page/recording/take-sentences.ts';

const named = (name: string): Error => Object.assign(new Error('Requested device not found'), { name });

test('each cause has its own sentence', () => {
  const sentences = ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'SomethingElse'].map((name) => microphoneProblem(named(name)));
  assert.match(sentences[0] ?? '', /may not use the microphone\. Allow it/);
  assert.match(sentences[1] ?? '', /No microphone was found/);
  assert.match(sentences[2] ?? '', /another program/i);
  assert.match(sentences[3] ?? '', /could not be opened \(SomethingElse\)/);
  assert.equal(new Set(sentences).size, 4);
  assert.match(microphoneProblem('no error at all'), /unknown error/);
});

test('a scene that cannot be recorded says why', () => {
  assert.equal(whyNotRecorded({ isSaved: true, canRecord: true }), null);
  assert.match(whyNotRecorded({ isSaved: false, canRecord: true }) ?? '', /save.*belongs to the saved words/i);
  assert.match(whyNotRecorded({ isSaved: true, canRecord: false }) ?? '', /id/);
  assert.match(whyNotRecorded(null) ?? '', /no longer has this scene/);
});

test('a refusal says what the person can do, and that the recording is still there', () => {
  assert.deepEqual(saveProblem({ ok: false, reason: 'refused', messages: ['Full.'] }), { lines: ['Full.'], isConflict: false });
  assert.match(saveProblem({ ok: false, reason: 'busy', messages: ['x'] }).lines[0] ?? '', /busy.*try again/i);
  const conflict = saveProblem({ ok: false, reason: 'conflict', messages: ['x'] });
  assert.ok(conflict.isConflict);
  assert.match(conflict.lines[0] ?? '', /plan\.json has changed.*text you have typed/);
});

test('the sentence about a saved take says whether it is used, and why not', () => {
  const saved: SavedTake = { number: 3, sceneId: 'scn_01', sceneName: 'Scene 1', url: null, end: 'done', isForTheseWords: true, notes: [] };
  const sentenceOf = (change: Partial<SavedTake>, use: 'used' | 'not_used') => takeSentence({ kind: 'saved', saved: { ...saved, ...change }, use, problem: null });
  assert.equal(sentenceOf({}, 'used'), 'Take 3 saved and used. Earlier takes are kept.');
  assert.equal(sentenceOf({ number: 1 }, 'used'), 'Take 1 saved and used.');
  assert.match(sentenceOf({ end: 'left' }, 'not_used'), /^Take 3 saved, but not used, because it was broken off\./);
  assert.match(sentenceOf({ end: 'limit' }, 'not_used'), /not used, because it reached the longest time/);
  assert.match(sentenceOf({ end: 'lost' }, 'not_used'), /not used, because the microphone stopped/);
  assert.match(sentenceOf({ isForTheseWords: false }, 'not_used'), /not used, because the plan has other words/);
  const failed = takeSentence({ kind: 'saved', saved, use: 'not_used', problem: { lines: ['Locked.'], isConflict: false } });
  assert.equal(failed, 'Take 3 is saved, but it could not be put in use.');
  assert.match(takeSentence({ kind: 'nothing_kept', why: 'too_short' }), /half a second.*nothing was kept/);
  assert.equal(takeSentence({ kind: 'recording' }), '');
});
