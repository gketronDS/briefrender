// How far can we trust a comparison of two versions? This file makes up versions whose real
// difference is known, compares them the way compare.ts does, and counts the right verdicts.
//
// What it assumes (docs/comparison-simulation.md explains why):
//   1. Each case has its own difficulty. The repeats of a case share it, so they are related:
//      a repeat says more about the same case and nothing about other cases.
//   2. A change does not help every case equally. Each case has its own effect, and some cases
//      can get worse while the average gets better.
//   3. Given a case and a version, each attempt succeeds or fails by chance alone.
//   4. The cases are a fair sample of the material that customers bring. Nothing here can test that.
import { differenceRange, findingOf } from './compare.ts';
import type { CasePair, Finding } from './compare.ts';
import { bellCurve, repeatableRandom } from './repeatable-random.ts';
import type { Random } from './repeatable-random.ts';

// Difficulty and effect are on the log-odds scale, where a chance can never leave 0 to 100%.
// On it 0 is a chance of 50%, 1 is 73%, and 2 is 88%.
export interface World {
  name: string;
  averageDifficulty: number;
  // How much cases differ in difficulty.
  difficultySpread: number;
  // How much the effect of a change differs between cases.
  effectSpread: number;
  // The share of cases that the change breaks: they nearly always fail afterwards.
  shareBroken: number;
}

// We do not know yet how unevenly a change to Briefrender works out over cases, so we try four
// guesses. Once there are real results, their spread should replace them.
const DIFFICULTY = { averageDifficulty: 0.5, difficultySpread: 1 };
export const WORLDS: readonly World[] = [
  { name: 'even', ...DIFFICULTY, effectSpread: 0.3, shareBroken: 0 },
  { name: 'uneven', ...DIFFICULTY, effectSpread: 1.2, shareBroken: 0 },
  { name: 'very uneven', ...DIFFICULTY, effectSpread: 2, shareBroken: 0 },
  { name: 'rare breakage', ...DIFFICULTY, effectSpread: 0.3, shareBroken: 0.1 },
];

export interface Plan {
  world: World;
  // The real rise in the share of attempts that go well, averaged over all possible cases.
  // 0.2 means from 60% to 80%, for example.
  realRise: number;
  // Cases that have nothing to do with each other. Ten cases from one source count as one.
  cases: number;
  repeats: number;
  smallestChangeThatMatters: number;
  simulations: number;
  seed: number;
}

export type Method = 'by_case' | 'every_attempt_alone';
export type VerdictShares = Record<Finding, number>;

export function simulate(plan: Plan): Record<Method, VerdictShares> {
  const random = repeatableRandom(plan.seed);
  const averageEffect = effectForRise(plan.world, plan.realRise);
  const counts = { by_case: noVerdicts(), every_attempt_alone: noVerdicts() };
  for (let run = 0; run < plan.simulations; run += 1) {
    const pairs = Array.from({ length: plan.cases }, (_, index) => drawCase(`case ${index}`, plan, averageEffect, random));
    counts.by_case[findingOf(differenceRange(pairs), plan.smallestChangeThatMatters)] += 1 / plan.simulations;
    counts.every_attempt_alone[findingIfAttemptsWereUnrelated(pairs, plan)] += 1 / plan.simulations;
  }
  return counts;
}

function noVerdicts(): VerdictShares {
  return { better: 0, worse: 0, about_the_same: 0, not_enough_evidence: 0 };
}

function drawCase(id: string, plan: Plan, averageEffect: number, random: Random): CasePair {
  const chances = drawChances(plan.world, averageEffect, random);
  return {
    id,
    baseline: shareOfSuccesses(chances.baseline, plan.repeats, random),
    candidate: shareOfSuccesses(chances.candidate, plan.repeats, random),
  };
}

function drawChances(world: World, averageEffect: number, random: Random): { baseline: number; candidate: number } {
  const difficulty = world.averageDifficulty + world.difficultySpread * bellCurve(random);
  const effect = averageEffect + world.effectSpread * bellCurve(random);
  const isBroken = random() < world.shareBroken;
  return { baseline: chanceOf(difficulty), candidate: isBroken ? CHANCE_WHEN_BROKEN : chanceOf(difficulty + effect) };
}

const CHANCE_WHEN_BROKEN = 0.02;

function chanceOf(logOdds: number): number {
  return 1 / (1 + Math.exp(-logOdds));
}

function shareOfSuccesses(chance: number, repeats: number, random: Random): number {
  let successes = 0;
  for (let repeat = 0; repeat < repeats; repeat += 1) {
    if (random() < chance) {
      successes += 1;
    }
  }
  return successes / repeats;
}

// The average effect that gives the wanted rise. Found by halving, on one large fixed set of
// cases: a larger effect always gives a larger rise.
const CASES_TO_FIND_EFFECT = 20_000;

export function effectForRise(world: World, realRise: number): number {
  let low = -10;
  let high = 10;
  while (high - low > 0.0001) {
    const middle = (low + high) / 2;
    if (averageRise(world, middle) < realRise) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return (low + high) / 2;
}

export function averageRise(world: World, averageEffect: number): number {
  return averageOf(realDifferences(world, averageEffect));
}

// The share of cases that a change makes worse, although it helps on average.
export function shareMadeWorse(world: World, realRise: number): number {
  const differences = realDifferences(world, effectForRise(world, realRise));
  return differences.filter((difference) => difference < 0).length / differences.length;
}

function realDifferences(world: World, averageEffect: number): number[] {
  const random = repeatableRandom(1);
  return Array.from({ length: CASES_TO_FIND_EFFECT }, () => {
    const { baseline, candidate } = drawChances(world, averageEffect, random);
    return candidate - baseline;
  });
}

// The usual shortcut, kept here to measure what it would cost: a textbook 95% range that counts
// 10 cases with 3 repeats as 30 results that have nothing to do with each other. It also ignores
// that both versions had the same cases.
function findingIfAttemptsWereUnrelated(pairs: readonly CasePair[], plan: Plan): Finding {
  const attempts = pairs.length * plan.repeats;
  const baseline = averageOf(pairs.map((pair) => pair.baseline));
  const candidate = averageOf(pairs.map((pair) => pair.candidate));
  const average = candidate - baseline;
  const reach = 1.96 * Math.sqrt((baseline * (1 - baseline) + candidate * (1 - candidate)) / attempts);
  return findingOf({ average, likely: { lowest: average - reach, highest: average + reach } }, plan.smallestChangeThatMatters);
}

function averageOf(numbers: readonly number[]): number {
  return numbers.reduce((total, number) => total + number, 0) / numbers.length;
}
