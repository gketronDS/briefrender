// What the teleprompter says about the microphone and about a take.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mayUseByItself } from './page/recording/take-flow.ts';
import type { SavedTake } from './page/recording/take-flow.ts';
import { microphoneProblem, saveProblem, takeSentence, useProblem, whyNotRecorded } from './page/recording/take-sentences.ts';

const named = (name: string): Error => Object.assign(new Error('Requested device not found'), { name });

test('each cause has its own sentence', () => {
  const sentences = ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'SomethingElse'].map((name) => microphoneProblem(named(name)));
  assert.match(sentences[0] ?? '', /may not use the microphone\. Allow it/);
  assert.match(sentences[1] ?? '', /No microphone was found/);
  assert.match(sentences[2] ?? '', /another program.*choose another microphone/i);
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
  assert.deepEqual(saveProblem({ ok: false, reason: 'refused', messages: ['Full.'] }), { lines: ['Full.'], remedy: 'try_again' });
  assert.match(saveProblem({ ok: false, reason: 'busy', messages: ['x'] }).lines[0] ?? '', /busy.*“Try again”/);
  const conflict = saveProblem({ ok: false, reason: 'conflict', messages: ['x'] });
  assert.equal(conflict.remedy, 'load_plan');
  assert.match(conflict.lines[0] ?? '', /plan\.json has changed.*text you have typed/);
});

test('a take that is saved but could not be used names the button that is there', () => {
  assert.deepEqual(useProblem({ ok: false, reason: 'refused', messages: ['Locked.'] }), { lines: ['Locked.'], remedy: 'try_again' });
  for (const reason of ['busy', 'conflict', 'no_answer'] as const) {
    const { lines, remedy } = useProblem({ ok: false, reason, messages: ['x'] });
    assert.match(lines.join(' '), /press “Use this take”/);
    assert.doesNotMatch(lines.join(' '), /Try again|waits here|only on this page/);
    assert.equal(remedy, reason === 'conflict' ? 'load_plan' : 'try_again');
  }
});

test('only a whole take with sound and for the words of the plan is put in use by itself', () => {
  const good = { end: 'done', isSilent: false, isForTheseWords: true } as const;
  assert.equal(mayUseByItself(good), true);
  for (const end of ['left', 'limit', 'lost', 'cut_short'] as const) {
    assert.equal(mayUseByItself({ ...good, end }), false);
  }
  assert.equal(mayUseByItself({ ...good, isSilent: true }), false);
  assert.equal(mayUseByItself({ ...good, isForTheseWords: false }), false);
});

test('the sentence about a saved take says whether it is used, and why not', () => {
  const saved: SavedTake = { number: 3, sceneId: 'scn_01', sceneName: 'Scene 1', url: null, end: 'done', isSilent: false, isForTheseWords: true, notes: [] };
  const sentenceOf = (change: Partial<SavedTake>, use: 'used' | 'not_used') => takeSentence({ kind: 'saved', saved: { ...saved, ...change }, use, problem: null });
  assert.equal(sentenceOf({}, 'used'), 'Take 3 saved and used. Earlier takes are kept.');
  assert.equal(sentenceOf({ number: 1 }, 'used'), 'Take 1 saved and used.');
  assert.match(sentenceOf({ end: 'left' }, 'not_used'), /^Take 3 saved, but not used, because it was broken off\./);
  assert.match(sentenceOf({ end: 'limit' }, 'not_used'), /not used, because it reached the longest time/);
  assert.match(sentenceOf({ end: 'lost' }, 'not_used'), /not used, because the microphone stopped/);
  assert.match(sentenceOf({ isForTheseWords: false }, 'not_used'), /not used, because the plan has other words/);
  assert.match(sentenceOf({ end: 'cut_short' }, 'not_used'), /not used, because.*the end may be missing/);
  assert.match(sentenceOf({ isSilent: true, end: 'left' }, 'not_used'), /not used, because no sound, or hardly any, arrived from the microphone/);
  const failed = takeSentence({ kind: 'saved', saved, use: 'not_used', problem: { lines: ['Locked.'], remedy: 'try_again' } });
  assert.equal(failed, 'Take 3 is saved, but it could not be put in use.');
  assert.match(takeSentence({ kind: 'nothing_kept', why: 'too_short' }), /half a second.*nothing was kept/);
  assert.equal(takeSentence({ kind: 'recording' }), '');
  assert.equal(takeSentence({ kind: 'saving', isSlow: false }), '');
  assert.match(takeSentence({ kind: 'saving', isSlow: true }), /not answered yet.*download/i);
});
