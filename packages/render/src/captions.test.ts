// SPIKE for the first demo; the planned render step replaces it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_LINE_CHARACTERS, buildVtt, cutIntoCueLines, placeCues, vttTime, wrapIntoLines } from './captions.ts';

const LONG_TEXT =
  'Revenue grew in every quarter of the year, while costs rose more slowly, so the margin widened. ' +
  'The third quarter had no recorded cost at all, which is worth checking with finance before the board meeting. ' +
  'Supercalifragilisticexpialidocious-and-even-longer-hyphenated-word stays legible.';

test('lines never exceed 42 characters and cues never exceed 2 lines', () => {
  for (const line of wrapIntoLines(LONG_TEXT)) {
    assert.ok(line.length <= MAX_LINE_CHARACTERS, `too long: "${line}"`);
  }
  const cues = cutIntoCueLines(LONG_TEXT);
  assert.ok(cues.every((lines) => lines.length >= 1 && lines.length <= 2));
  // Breaking only between words: joining the lines gives the words back.
  assert.equal(wrapIntoLines('one two  three').join(' '), 'one two three');
});

test('cue frames sum to the scene frames, in word order and without gaps', () => {
  for (const frameCount of [1, 7, 138, 1039]) {
    const cues = placeCues(cutIntoCueLines(LONG_TEXT), 100, frameCount);
    assert.equal(cues[0]?.startFrame, 100);
    assert.equal(cues[cues.length - 1]?.endFrame, 100 + frameCount);
    const total = cues.reduce((sum, cue) => sum + (cue.endFrame - cue.startFrame), 0);
    assert.equal(total, frameCount);
    for (let index = 1; index < cues.length; index += 1) {
      assert.equal(cues[index]?.startFrame, cues[index - 1]?.endFrame);
    }
  }
});

test('a scene with no narration has no cues', () => {
  assert.deepEqual(placeCues(cutIntoCueLines('   '), 0, 90), []);
});

test('the VTT file uses the same cues and frame times', () => {
  const cues = placeCues([['Hello there.'], ['Second cue', 'two lines.']], 0, 60);
  assert.equal(vttTime(45), '00:00:01.500');
  assert.equal(
    buildVtt(cues),
    'WEBVTT\n\n1\n00:00:00.000 --> 00:00:00.667\nHello there.\n\n2\n00:00:00.667 --> 00:00:02.000\nSecond cue\ntwo lines.\n',
  );
});
