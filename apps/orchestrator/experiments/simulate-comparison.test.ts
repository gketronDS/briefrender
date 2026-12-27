import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORLDS, averageRise, effectForRise, shareMadeWorse, simulate } from './simulate-comparison.ts';
import type { Plan } from './simulate-comparison.ts';
import { bellCurve, repeatableRandom } from './repeatable-random.ts';

const [even, , veryUneven] = WORLDS;
assert.ok(even !== undefined && veryUneven !== undefined);

function planWith(changes: Partial<Plan>): Plan {
  return { world: veryUneven!, realRise: 0, cases: 10, repeats: 3, smallestChangeThatMatters: 0.05, simulations: 400, seed: 3, ...changes };
}

test('the simulated change really has the size that was asked for', () => {
  for (const world of WORLDS) {
    assert.ok(Math.abs(averageRise(world, effectForRise(world, 0.2)) - 0.2) < 0.001, world.name);
  }
});

test('the same plan gives the same shares, and they add up to one', () => {
  const plan = planWith({ simulations: 50 });
  const { by_case } = simulate(plan);
  assert.deepEqual(simulate(plan).by_case, by_case);
  const total = Object.values(by_case).reduce((sum, share) => sum + share, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
});

test('many repeats of few cases fool a count of attempts, and not a count of cases', () => {
  const { by_case, every_attempt_alone } = simulate(planWith({ repeats: 20 }));
  assert.ok(by_case.better + by_case.worse < 0.08, JSON.stringify(by_case));
  assert.ok(every_attempt_alone.better + every_attempt_alone.worse > 0.25, JSON.stringify(every_attempt_alone));
});

test('new cases find a real improvement more often than the same number of repeats', () => {
  const fewCases = simulate(planWith({ realRise: 0.2, cases: 10, repeats: 12 }));
  const manyCases = simulate(planWith({ realRise: 0.2, cases: 40, repeats: 3 }));
  assert.ok(manyCases.by_case.better > fewCases.by_case.better + 0.2);
});

test('without repeats a small set finds almost nothing', () => {
  assert.ok(simulate(planWith({ world: even!, realRise: 0.2, repeats: 1 })).by_case.better < 0.1);
});

test('the bell curve lies around 0 with a spread of 1', () => {
  const random = repeatableRandom(5);
  const numbers = Array.from({ length: 50_000 }, () => bellCurve(random));
  const average = numbers.reduce((sum, number) => sum + number, 0) / numbers.length;
  const spread = Math.sqrt(numbers.reduce((sum, number) => sum + (number - average) ** 2, 0) / numbers.length);
  assert.ok(Math.abs(average) < 0.02 && Math.abs(spread - 1) < 0.02, `${average}, ${spread}`);
});

test('the more uneven a change, the more cases it makes worse', () => {
  const shares = WORLDS.map((world) => Math.round(shareMadeWorse(world, 0.2) * 100));
  assert.deepEqual(shares, [0, 11, 17, 10]);
});
