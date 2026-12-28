// What the page says about the video file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contentsSentence, fileDetails, fileSummary, outdatedSentence, prepareLabel } from './page/download-words.ts';

const withSound = { state: 'ready', hasSound: true } as const;
const withoutAudio = { state: 'ready', hasSound: false } as const;
const audioDoesNotFit = { state: 'only_without_sound', problems: ['Scene 1'] } as const;
const nextWithProblems = { ...audioDoesNotFit, problems: [...audioDoesNotFit.problems] };

test('the finished file is described as it is, not as the page would make it', () => {
  assert.equal(fileSummary({ height: 1080, hasCaptions: true }), 'MP4 · 1080p · Captions included');
  assert.equal(fileSummary({ height: 720, hasCaptions: false }), 'MP4 · 720p · No captions in the picture');
  assert.equal(fileDetails({ seconds: 65.9, bytes: 12_340_000, hasSound: true }), '01:06 · 12.3 MB · With sound');
  assert.equal(fileDetails({ seconds: 8, bytes: 40_000, hasSound: false }), '00:08 · less than 0.1 MB · No sound');
});

test('silence is not passed off as a voice', () => {
  assert.match(contentsSentence(withSound, ['matches', 'no_words']), /and with its sound\.$/);
  assert.match(contentsSentence(withSound, ['silent', 'no_words']), /nobody speaks/);
  assert.match(contentsSentence(withoutAudio, ['none']), /no sound, because there is no audio yet/);
});

test('a video that can only be made without sound says so on its button too', () => {
  assert.match(contentsSentence(nextWithProblems, ['outdated']), /only be made without any sound/);
  assert.equal(prepareLabel(nextWithProblems, false), 'Prepare MP4 download, without sound');
  assert.equal(prepareLabel(withSound, true), 'Prepare it again');
});

test('an outdated file says what is newer', () => {
  assert.equal(outdatedSentence({ isCurrent: true, hasSound: false }, withoutAudio), null);
  assert.match(outdatedSentence({ isCurrent: false, hasSound: false }, withSound) ?? '', /it has no sound/);
  assert.match(outdatedSentence({ isCurrent: false, hasSound: true }, withSound) ?? '', /the words, the slides, the audio or your face in it changed/);
});
