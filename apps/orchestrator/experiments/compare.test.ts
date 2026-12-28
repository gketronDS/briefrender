import assert from 'node:assert/strict';
import { test } from 'node:test';
import { differenceRange, everyGroupAverage, findingOf, randomGroupAverages } from './compare.ts';
import type { CasePair } from './compare.ts';

function pairsWith(differences: number[]): CasePair[] {
  return differences.map((difference, index) => ({ id: `case ${index}`, baseline: 0.5, candidate: 0.5 + difference }));
}

const verdict = (differences: number[]) => findingOf(differenceRange(pairsWith(differences)), 0.05);

const near = (first: number | undefined, second: number) => first !== undefined && Math.abs(first - second) < 1e-6;

test('two small examples, worked out by hand', () => {
  // Six cases have 63 groups, plus the empty one. 2.5% of 64 is one group at each end, so the
  // range runs from the worst case alone to the best case alone.
  const six = differenceRange(pairsWith([0.05, 0.1, 0.2, 0.25, 0.3, 0.4]));
  assert.ok(near(six.average, 1.3 / 6) && near(six.likely?.lowest, 0.05) && near(six.likely?.highest, 0.4));

  // Eight cases have 256 groups: six at each end. With seven cases at 0 and one at 0.4, the
  // highest averages are 0.4 alone and then, seven times, 0.4 with one other case.
  const eight = differenceRange(pairsWith([0, 0, 0, 0, 0, 0, 0, 0.4]));
  assert.ok(near(eight.likely?.lowest, 0) && near(eight.likely?.highest, 0.2));
  // Six cases of their own at the low end, in steps of 0.01: -0.4 alone; with one other case the
  // averages are -0.2, -0.195, -0.19, -0.185 and -0.18. The sixth counted from the end is -0.18.
  const steps = differenceRange(pairsWith([-0.4, 0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06]));
  assert.ok(near(steps.likely?.lowest, -0.18), String(steps.likely?.lowest));
});

test('a range that ends at exactly 0 is no win, whatever the rounding of thirds does', () => {
  const baseline = [2, 1, 1, 1, 2, 1, 2, 2, 1, 3];
  const candidate = [3, 2, 2, 2, 3, 3, 2, 1, 2, 3];
  const pairs = baseline.map((passed, index) => ({ id: `case ${index}`, baseline: passed / 3, candidate: candidate[index]! / 3 }));
  assert.equal(differenceRange(pairs).likely?.lowest, 0);
  assert.equal(findingOf(differenceRange(pairs), 0.05), 'not_enough_evidence');
});

test('groups drawn at random give the same range as every group', () => {
  const differences = [0.31, -0.12, 0.07, 0.22, 0.18, -0.05, 0.4, 0.02, 0.15, 0.27, -0.2, 0.09];
  const sorted = [everyGroupAverage(differences), randomGroupAverages(differences)].map((averages) => averages.sort());
  for (const share of [0.025, 0.25, 0.5, 0.975]) {
    const [every, random] = sorted.map((averages) => averages[Math.floor(averages.length * share)] ?? NaN);
    assert.ok(Math.abs(every! - random!) < 0.01, `${share}: ${every} and ${random}`);
  }
});

test('a missing score and a case that is there twice are refused', () => {
  const pairs = pairsWith([0.2, -0.1, 0.2, 0, 0.2, 0.3, 0.2, NaN]);
  assert.throws(() => differenceRange(pairs), /shares of case 7 must be numbers/);
  assert.throws(() => differenceRange(pairsWith([0.1, 0.1]).map((pair) => ({ ...pair, id: 'same' }))), /once/);
});

test('better means surely above 0, also when the gain may be small', () => {
  assert.equal(verdict([0.01, 0.02, 0.03, 0.01, 0.02, 0.06]), 'better');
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
