// Compares two versions of Briefrender on the same test cases and says what the results show.
// It knows nothing about cases, prompts or models: it gets one pair of numbers per case.
//
// The question is not "which average is higher?" but "could this difference be luck?". To
// answer it, we look at what the average difference would have been with other choices of cases:
// we take every possible group of them, note each group's average, and leave out the most extreme
// 2.5% at both ends. What is left is the range in which the real difference probably lies.
// (Statisticians call this Hartigan's typical-value theorem. It needs no table and does not
// assume a bell curve. It does assume that luck pushes a case up as easily as down.)

import { repeatableRandom } from './repeatable-random.ts';

export interface CasePair {
  // One case, or several cases from the same material taken together: those are related, and
  // counting them one by one would make the results look surer than they are.
  id: string;
  // The share of attempts that went well, from 0 to 1.
  baseline: number;
  candidate: number;
}

export interface DifferenceRange {
  // Candidate minus baseline: above 0 means that the candidate did better.
  average: number;
  // Null when there are too few cases to say how far luck could reach.
  likely: { lowest: number; highest: number } | null;
}

// `better` means: surely above 0. The real gain can still be smaller than the smallest change that
// matters, so always read the range next to the verdict.
export type Finding = 'better' | 'worse' | 'about_the_same' | 'not_enough_evidence';

// With fewer cases, not even a win on every one of them is rare enough to rule out luck.
export const FEWEST_CASES = 6;
const SHARE_LEFT_OUT_AT_EACH_END = 0.025;

// 12 cases have 4,095 groups. With more cases we draw this many groups at random instead, with a
// fixed seed: the same results must always give the same verdict.
const MOST_CASES_FOR_EVERY_GROUP = 12;
const RANDOM_GROUPS = 10_000;
const SEED = 20_261_227;

export function differenceRange(pairs: readonly CasePair[]): DifferenceRange {
  if (pairs.length === 0) {
    throw new Error('A comparison needs at least one case.');
  }
  refuseUnusablePairs(pairs);
  const differences = pairs.map((pair) => pair.candidate - pair.baseline);
  const average = differences.reduce((total, difference) => total + difference, 0) / differences.length;
  if (pairs.length < FEWEST_CASES) {
    return { average, likely: null };
  }

  const averages = groupAverages(differences).map(withoutRoundingNoise).sort();
  // The one group with no case in it has no average, but it counts as a possible group.
  const possibleGroups = averages.length + 1;
  const leftOut = Math.floor(possibleGroups * SHARE_LEFT_OUT_AT_EACH_END);
  const lowest = averages[leftOut - 1] ?? average;
  const highest = averages[averages.length - leftOut] ?? average;
  return { average, likely: { lowest, highest } };
}

// `smallestChangeThatMatters` is fixed before the run: a smaller difference is not worth acting on.
export function findingOf(range: DifferenceRange, smallestChangeThatMatters: number): Finding {
  if (range.likely === null) {
    return 'not_enough_evidence';
  }
  const { lowest, highest } = range.likely;
  // First, because with many cases a difference can be certain and still too small to matter.
  if (lowest > -smallestChangeThatMatters && highest < smallestChangeThatMatters) {
    return 'about_the_same';
  }
  if (lowest > 0) {
    return 'better';
  }
  if (highest < 0) {
    return 'worse';
  }
  return 'not_enough_evidence';
}

// A missing score would otherwise count as a very high one, and related cases as separate proof.
function refuseUnusablePairs(pairs: readonly CasePair[]): void {
  const isShare = (value: number) => value >= 0 && value <= 1;
  const unusable = pairs.find((pair) => !isShare(pair.baseline) || !isShare(pair.candidate));
  if (unusable !== undefined) {
    throw new Error(`The shares of ${unusable.id} must be numbers from 0 to 1.`);
  }
  if (new Set(pairs.map((pair) => pair.id)).size !== pairs.length) {
    throw new Error('Each case may be in a comparison once.');
  }
}

// Adding thirds gives sums such as 0.00000000000000001 where the answer is 0, and the verdict
// asks whether a range lies above 0.
function withoutRoundingNoise(value: number): number {
  return Math.round(value * 1e9) / 1e9;
}

// The averages of the groups, in no order.
function groupAverages(differences: readonly number[]): Float64Array {
  return differences.length <= MOST_CASES_FOR_EVERY_GROUP ? everyGroupAverage(differences) : randomGroupAverages(differences);
}

export function everyGroupAverage(differences: readonly number[]): Float64Array {
  // Each number from 1 to 2^n - 1 stands for one group: bit i says whether case i is in it.
  const groupCount = 2 ** differences.length;
  const sums = new Float64Array(groupCount);
  const sizes = new Uint8Array(groupCount);
  const averages = new Float64Array(groupCount - 1);
  for (let group = 1; group < groupCount; group += 1) {
    // The same group without its lowest case was worked out earlier, because its number is smaller.
    const withoutLowestCase = group & (group - 1);
    const lowestCase = 31 - Math.clz32(group ^ withoutLowestCase);
    sums[group] = (sums[withoutLowestCase] ?? 0) + (differences[lowestCase] ?? 0);
    sizes[group] = (sizes[withoutLowestCase] ?? 0) + 1;
    averages[group - 1] = (sums[group] ?? 0) / (sizes[group] ?? 1);
  }
  return averages;
}

// Exported so that a test can compare it with everyGroupAverage.
export function randomGroupAverages(differences: readonly number[]): Float64Array {
  const random = repeatableRandom(SEED);
  const averages = new Float64Array(RANDOM_GROUPS);
  for (let index = 0; index < RANDOM_GROUPS; index += 1) {
    let sum = 0;
    let size = 0;
    // With more than 12 cases an empty group is so rare that drawing again costs nothing.
    while (size === 0) {
      let coins = 0;
      for (let position = 0; position < differences.length; position += 1) {
        // One random number holds 32 coin tosses, one per case. Drawing one per case is slow.
        coins = position % 32 === 0 ? Math.floor(random() * 2 ** 32) : coins >>> 1;
        if ((coins & 1) === 1) {
          sum += differences[position] ?? 0;
          size += 1;
        }
      }
    }
    averages[index] = sum / size;
  }
  return averages;
}
