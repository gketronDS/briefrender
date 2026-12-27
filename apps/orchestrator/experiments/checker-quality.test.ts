import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkerQuality, likelyShare, precisionWhen } from './checker-quality.ts';
import type { CheckedExample } from './checker-quality.ts';
import { measureFactCheck } from './measure-fact-check.ts';
import { NARRATION_EXAMPLES } from './narration-examples.ts';

const examples = (count: number, isWrong: boolean, answer: CheckedExample['answer']): CheckedExample[] =>
  Array.from({ length: count }, () => ({ isWrong, answer }));

test('counts what was caught, missed and stopped for nothing', () => {
  const quality = checkerQuality([
    ...examples(6, true, 'flagged'),
    ...examples(1, true, 'not_flagged'),
    ...examples(1, true, 'not_looked'),
    ...examples(2, false, 'flagged'),
    ...examples(8, false, 'not_flagged'),
  ]);
  // An error in a narration that the check did not look at is missed all the same.
  assert.equal(quality.recall, 6 / 8);
  assert.equal(quality.falsePositiveRate, 2 / 10);
  assert.equal(quality.precision, 6 / 8);
  assert.equal(quality.notLooked, 1);
});

test('without examples there is no answer, rather than a perfect one', () => {
  const quality = checkerQuality(examples(3, true, 'not_flagged'));
  assert.equal(quality.recall, 0);
  assert.equal(quality.precision, null);
  assert.equal(quality.falsePositiveRate, null);
  assert.equal(precisionWhen(0.1, quality), null);
  assert.equal(likelyShare(0, 0), null);
});

test('the rarer the errors, the more of the alarms are false', () => {
  const quality = checkerQuality([...examples(9, true, 'flagged'), ...examples(1, true, 'not_flagged'), ...examples(1, false, 'flagged'), ...examples(9, false, 'not_flagged')]);
  assert.equal(quality.precision, 0.9);
  assert.equal(precisionWhen(0.1, quality), 0.5);
});

test('few examples leave a wide range', () => {
  // Checked against a published table of Wilson ranges: 5 of 10 gives 23.7% to 76.3%.
  const likely = likelyShare(5, 10);
  assert.ok(likely !== null && Math.abs(likely.lowest - 0.237) < 0.001 && Math.abs(likely.highest - 0.763) < 0.001);
});

test('no narration is there twice, also not once as right and once as wrong', () => {
  const texts = NARRATION_EXAMPLES.flatMap(({ element, right, wrong }) => [...right, ...wrong].map(([, narration]) => `${element}: ${narration}`));
  assert.equal(new Set(texts).size, texts.length);
});

// These are measurements and no targets. When the fact check changes they may change too: put in
// the new counts and say in the pull request whether the check got better.
test('what the fact check does today', async () => {
  const counts = async (cites: boolean) => {
    const { wrong, wrongFlagged, right, rightFlagged, notLooked } = checkerQuality(await measureFactCheck({ cites }));
    return { wrong, wrongFlagged, right, rightFlagged, notLooked };
  };
  assert.deepEqual(await counts(true), { wrong: 34, wrongFlagged: 7, right: 25, rightFlagged: 8, notLooked: 31 });
  assert.deepEqual(await counts(false), { wrong: 34, wrongFlagged: 12, right: 25, rightFlagged: 15, notLooked: 0 });
});
