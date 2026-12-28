import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkerQuality, likelyShare, precisionWhen } from './checker-quality.ts';
import type { CheckedExample } from './checker-quality.ts';
import { measureFactCheck } from './measure-fact-check.ts';
import type { Setting } from './measure-fact-check.ts';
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
  // 1 in 100: 0.009 true alarms against 0.099 false ones.
  assert.ok(Math.abs((precisionWhen(0.01, quality) ?? 0) - 0.009 / 0.108) < 1e-9);
});

test('few examples leave a wide range', () => {
  // Checked against a published table of Wilson ranges: 5 of 10 gives 23.7% to 76.3%.
  const likely = likelyShare(5, 10);
  assert.ok(likely !== null && Math.abs(likely.lowest - 0.237) < 0.001 && Math.abs(likely.highest - 0.763) < 0.001);
  // And away from the middle: 1 of 10 gives 1.8% to 40.4%.
  const rare = likelyShare(1, 10);
  assert.ok(rare !== null && Math.abs(rare.lowest - 0.018) < 0.001 && Math.abs(rare.highest - 0.404) < 0.001);
});

test('no narration is there twice, also not once as right and once as wrong', () => {
  const texts = NARRATION_EXAMPLES.flatMap(({ element, right, wrong }) => [...right, ...wrong].map(([, narration]) => `${element}: ${narration}`));
  assert.equal(new Set(texts).size, texts.length);
});

// These are measurements and no targets. When the fact check changes they may change too: put in
// the new counts and say in the pull request whether the check got better.
test('what the fact check does today', async () => {
  const counts = async (setting: Setting) => {
    const { wrongFlagged, rightFlagged, notLooked } = checkerQuality(await measureFactCheck(setting));
    return { wrongFlagged, rightFlagged, notLooked };
  };
  assert.deepEqual(await counts({ cites: true, inDeck: false }), { wrongFlagged: 7, rightFlagged: 8, notLooked: 31 });
  assert.deepEqual(await counts({ cites: false, inDeck: false }), { wrongFlagged: 12, rightFlagged: 15, notLooked: 0 });
  assert.deepEqual(await counts({ cites: true, inDeck: true }), { wrongFlagged: 3, rightFlagged: 2, notLooked: 31 });
  assert.deepEqual(await counts({ cites: false, inDeck: true }), { wrongFlagged: 7, rightFlagged: 4, notLooked: 0 });
});
