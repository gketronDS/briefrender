import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WAITS_BEFORE_ATTEMPTS_MS, randomizedWait } from './attempts.ts';

test('a wait lasts from half of its length up to all of it', () => {
  assert.deepEqual([0, 0.5, 1].map((random) => randomizedWait(1_000, () => random)), [500, 750, 1_000]);
});

test('without being told, two waits are not of the same length, and none is out of bounds', () => {
  const waits = Array.from({ length: 100 }, () => randomizedWait(1_000));
  assert.ok(waits.every((wait) => wait >= 500 && wait <= 1_000));
  assert.ok(new Set(waits).size > 1);
});

test('the first attempt does not wait', () => {
  assert.equal(randomizedWait(WAITS_BEFORE_ATTEMPTS_MS[0]), 0);
});
