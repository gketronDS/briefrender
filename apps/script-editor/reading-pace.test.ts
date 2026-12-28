// How far the teleprompter has come, and what it says at the end. The times are the browser's, in
// milliseconds; positions are counted in words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fittingPace, makeReadingPace, resultSentence, wordsOf } from './page/recording/reading-pace.ts';

const nearly = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test('words are what stands between white space, with their place in the text', () => {
  assert.deepEqual(wordsOf('  One,\n\ntwo\u00a0— three '), [
    { start: 2, end: 6 },
    { start: 8, end: 11 },
    { start: 12, end: 13 },
    { start: 14, end: 19 },
  ]);
  assert.deepEqual(wordsOf(' \n\t'), []);
  assert.equal(wordsOf('שלום עולם 👩‍🚀').length, 3);
});

test('a pace is a multiple of 5 between 60 and 260', () => {
  assert.equal(fittingPace(2.5 * 60), 150);
  assert.equal(fittingPace(152.6), 155);
  assert.equal(fittingPace(3), 60);
  assert.equal(fittingPace(1_000), 260);
});

test('the position follows the time at an even pace and stops at the last word', () => {
  const pace = makeReadingPace(10, 120);
  assert.equal(pace.position(5_000), 0, 'not started');
  pace.run(5_000);
  nearly(pace.position(6_000), 2);
  nearly(pace.position(7_250), 4.5);
  assert.equal(pace.position(60_000), 10);
  assert.equal(pace.isAtEnd(9_999), false);
  assert.equal(pace.isAtEnd(10_000), true);
});

test('a new speed counts from now on, without a jump', () => {
  const pace = makeReadingPace(100, 60);
  pace.run(0);
  pace.setWordsPerMinute(240, 10_000);
  nearly(pace.position(10_000), 10);
  nearly(pace.position(11_000), 14);
  assert.equal(pace.spokenMs(11_000), 11_000);
});

test('a pause stops both the words and the time spoken', () => {
  const pace = makeReadingPace(100, 60);
  pace.run(0);
  pace.pause(3_000);
  pace.setWordsPerMinute(120, 50_000);
  nearly(pace.position(60_000), 3);
  assert.equal(pace.spokenMs(60_000), 3_000);
  pace.run(60_000);
  nearly(pace.position(61_000), 5);
  assert.equal(pace.spokenMs(61_000), 4_000);
});

test('starting or pausing twice changes nothing', () => {
  const pace = makeReadingPace(100, 60);
  pace.run(0);
  pace.run(2_000);
  assert.equal(pace.spokenMs(3_000), 3_000);
  pace.pause(3_000);
  pace.pause(4_000);
  assert.equal(pace.spokenMs(5_000), 3_000);
});

test('a jump moves the words but not the time spoken, and stays inside the text', () => {
  const pace = makeReadingPace(100, 60);
  pace.run(0);
  pace.jumpTo(40, 5_000);
  nearly(pace.position(6_000), 41);
  assert.equal(pace.spokenMs(6_000), 6_000);
  pace.jumpTo(-3, 6_000);
  assert.equal(pace.position(6_000), 0);
  pace.jumpTo(1_000, 6_000);
  assert.equal(pace.position(6_000), 100);
});

test('a time before the last change counts as no time at all', () => {
  const pace = makeReadingPace(100, 60);
  pace.run(1_000);
  assert.equal(pace.position(900), 0);
  assert.equal(pace.spokenMs(900), 0);
});

test('the result compares with the plan, and says when the plan is about other words', () => {
  assert.equal(resultSentence(14_240, 12, true), 'You took 14.2 s. The plan allows 12.0 s for these words.');
  assert.equal(resultSentence(14_240, 12, false), 'You took 14.2 s. The plan allows 12.0 s for the saved words, not for these.');
  assert.equal(resultSentence(14_240, null, true), 'You took 14.2 s. The plan has no usable length for this scene.');
});
