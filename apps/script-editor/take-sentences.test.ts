// What the teleprompter says about the microphone and about a take.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mayUseByItself } from './page/recording/take-flow.ts';
import type { SavedTake, TakeState } from './page/recording/take-flow.ts';
import { cannotStart, lostSentence, openButtonText, openingProblem, saveProblem, statusSentence, takeSentence, tooLargeProblem, useProblem, whyNotRecorded } from './page/recording/take-sentences.ts';

const named = (name: string): Error => Object.assign(new Error('Requested device not found'), { name });

test('each cause has its own sentence', () => {
  const sentences = ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'SomethingElse'].map((name) => openingProblem(named(name), false));
  assert.match(sentences[0] ?? '', /may not use the microphone\. Allow it/);
  assert.match(sentences[1] ?? '', /No microphone was found/);
  assert.match(sentences[2] ?? '', /another program.*another microphone, you can choose/i);
  assert.match(sentences[3] ?? '', /could not be opened \(SomethingElse\)/);
  assert.equal(new Set(sentences).size, 4);
  assert.match(openingProblem('no error at all', false), /unknown error/);
});

test('a device that does not start can be replaced by another from the list', () => {
  for (const name of ['NotReadableError', 'AbortError']) {
    assert.match(openingProblem(named(name), true), /If you have another camera or microphone, you can choose that one from its list instead\.$/);
    assert.match(openingProblem(named(name), false), /If you have another microphone, you can choose that one from its list instead\.$/);
  }
  // Without permission or without a device there is no list to choose from.
  for (const name of ['NotAllowedError', 'NotFoundError']) {
    assert.doesNotMatch(openingProblem(named(name), true), /from its list/);
  }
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
  const saved: SavedTake = { number: 3, sceneId: 'scn_01', sceneName: 'Scene 1', url: null, end: 'done', isSilent: false, isForTheseWords: true, face: 'none', videoUrl: null, notes: [] };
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

test('without a camera the person is told how to go on, also with the voice alone', () => {
  const sentences = ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'SomethingElse'].map((name) => openingProblem(named(name), true));
  assert.match(sentences[0] ?? '', /may not use the camera or the microphone\. Allow both/);
  assert.match(sentences[1] ?? '', /No camera or no microphone was found/);
  assert.match(sentences[2] ?? '', /another program/i);
  assert.match(sentences[3] ?? '', /could not be opened \(SomethingElse\)/);
  sentences.push(cannotStart(named('SomethingElse'), true), lostSentence('camera', true));
  for (const sentence of sentences) {
    assert.ok(sentence.includes(`press “${openButtonText(true)}”`), sentence);
    assert.match(sentence, /“Record my voice”, which needs no camera/);
  }
  // Who records the voice alone reads nothing about a camera.
  for (const sentence of [openingProblem(named('NotFoundError'), false), cannotStart(named('x'), false), lostSentence('microphone', false)]) {
    assert.doesNotMatch(sentence, /camera/);
    assert.ok(sentence.includes(`press “${openButtonText(false)}”`), sentence);
  }
});

test('a long save of a face is explained and does not alarm', () => {
  const microphone = { kind: 'on', withCamera: true } as const;
  const saving = { kind: 'saving', isSlow: true } as const;
  assert.match(statusSentence({ microphone, take: saving }, 'ended', null, false), /making the video of your take.*half a minute/);
  assert.equal(statusSentence({ microphone: { kind: 'on', withCamera: false }, take: saving }, 'ended', null, false), 'Saving the recording…');
  assert.match(takeSentence(saving, true), /^This is normal.*download.*eleven minutes/i);
  assert.match(takeSentence(saving, false), /not answered yet.*five minutes/i);
  assert.match(statusSentence({ microphone, take: { kind: 'none' } }, 'ready', null, false), /^The camera and the microphone are on\./);
  assert.match(statusSentence({ microphone: { kind: 'asking', withCamera: true }, take: { kind: 'none' } }, 'ready', null, false), /camera and the microphone.*allow both/);
});

test('closing during a save is confirmed, and the devices are said to be off', () => {
  const sentenceOf = (take: TakeState, withCamera: boolean, isClosing: boolean) => statusSentence({ microphone: { kind: 'released', withCamera }, take }, 'ended', null, isClosing);
  for (const withCamera of [true, false]) {
    assert.match(sentenceOf({ kind: 'saving', isSlow: false }, withCamera, true), /^Saving the recording.* The teleprompter closes when the take is saved\.$/);
    assert.doesNotMatch(sentenceOf({ kind: 'saving', isSlow: false }, withCamera, false), /closes/);
  }
  // Nothing can be opened before the take is saved or thrown away.
  const unsaved: TakeState = { kind: 'unsaved', problem: { lines: ['No.'], remedy: 'try_again' } };
  assert.equal(sentenceOf(unsaved, true, false), 'The camera and the microphone are off.');
  assert.equal(sentenceOf(unsaved, false, false), 'The microphone is off.');
  assert.equal(sentenceOf({ kind: 'none' }, false, false), 'The microphone is off. To record, press “Open the microphone”.');
});

test('a saved face take says whether the face is shown', () => {
  const saved: SavedTake = { number: 2, sceneId: 'scn_01', sceneName: 'Scene 1', url: null, end: 'done', isSilent: false, isForTheseWords: true, face: 'shown', videoUrl: null, notes: [] };
  const sentenceOf = (change: Partial<SavedTake>, use: 'used' | 'not_used') => takeSentence({ kind: 'saved', saved: { ...saved, ...change }, use, problem: null });
  assert.equal(sentenceOf({}, 'used'), 'Take 2 saved and used, with your face. Earlier takes are kept.');
  assert.equal(sentenceOf({ face: 'not_shown' }, 'used'), 'Take 2 saved and used, but without your face. Earlier takes are kept.');
  assert.match(sentenceOf({ end: 'camera_lost' }, 'not_used'), /not used, because the camera stopped/);
});

test('a recording that is too large is not sent, and can only be downloaded', () => {
  assert.equal(tooLargeProblem({ size: 300_000_000 }, true), null);
  const problem = tooLargeProblem({ size: 300_000_001 }, true);
  assert.equal(problem?.remedy, 'only_download');
  assert.match(problem?.lines[0] ?? '', /300 MB/);
});
