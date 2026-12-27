import assert from 'node:assert/strict';
import { test } from 'node:test';
import { differenceRange, findingOf } from './compare.ts';
import type { CasePair } from './compare.ts';

function pairsWith(differences: number[]): CasePair[] {
  return differences.map((difference, index) => ({ id: `case ${index}`, baseline: 0.5, candidate: 0.5 + difference }));
}

const verdict = (differences: number[]) => findingOf(differenceRange(pairsWith(differences)), 0.05);

test('a small worked example, done by hand', () => {
  // Six cases have 63 groups, plus the empty one. 2.5% of 64 is one group at each end, so the
  // range runs from the lowest group (the worst case alone) to the highest (the best alone).
  const range = differenceRange(pairsWith([0.1, 0.2, 0.3, 0.1, 0.2, 0.3]));
  assert.ok(Math.abs(range.average - 0.2) < 1e-9);
  assert.ok(range.likely !== null && Math.abs(range.likely.lowest - 0.1) < 1e-9 && Math.abs(range.likely.highest - 0.3) < 1e-9);
});

test('the four verdicts', () => {
  assert.equal(verdict([0.1, 0.2, 0.3, 0.1, 0.2, 0.3]), 'better');
  assert.equal(verdict([-0.1, -0.2, -0.3, -0.1, -0.2, -0.3]), 'worse');
  assert.equal(verdict([0.01, -0.01, 0, 0.02, -0.02, 0]), 'about_the_same');
  assert.equal(verdict([0.5, -0.4, 0.3, 0, 0.2, -0.1]), 'not_enough_evidence');
});

test('a certain difference that is too small to matter is no win', () => {
  assert.equal(verdict(Array.from({ length: 30 }, () => 0.01)), 'about_the_same');
});

test('five wins out of five cases prove nothing, and no case at all is a mistake', () => {
  assert.equal(verdict([0.5, 0.5, 0.5, 0.5, 0.5]), 'not_enough_evidence');
  assert.throws(() => differenceRange([]), /at least one case/);
});

test('swapping the two versions turns the verdict around, also with many cases', () => {
  const differences = Array.from({ length: 40 }, (_, index) => (index % 4 === 0 ? -0.1 : 0.3));
  assert.equal(verdict(differences), 'better');
  assert.equal(verdict(differences.map((difference) => -difference)), 'worse');
});

test('the same results always give the same range', () => {
  const pairs = pairsWith(Array.from({ length: 25 }, (_, index) => Math.sin(index) / 3));
  assert.deepEqual(differenceRange(pairs), differenceRange(pairs));
});
