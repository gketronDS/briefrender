// The names and the times on the cards of the scenes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clockText, preciseClockText, sceneName, startTimes } from './page/scene-times.ts';

const lasting = (seconds: number) => ({ length: { seconds, from: 'plan' as const } });

test('a scene starts where the ones before it end; one without a length takes no time', () => {
  assert.deepEqual(startTimes([lasting(2.5), { length: null }, lasting(4), lasting(1)]), [0, 2.5, 2.5, 6.5]);
  assert.deepEqual(startTimes([]), []);
});

test('times as a clock shows them', () => {
  assert.deepEqual([0, 0.9, 59.99, 60, 65.9, 7_200].map(clockText), ['00:00', '00:00', '00:59', '01:00', '01:05', '120:00']);
  const thirtyThirtieths = Array.from({ length: 30 }).reduce<number>((sum) => sum + 1 / 30, 0);
  assert.equal(clockText(thirtyThirtieths), '00:01');
  assert.deepEqual([0, 3.44, 59.96, 65.9].map(preciseClockText), ['00:00.0', '00:03.4', '01:00.0', '01:05.9']);
});

test('a scene without a title is called by its number', () => {
  assert.equal(sceneName(3, null), 'Scene 3');
  assert.equal(sceneName(1, 'What changed'), 'Scene 1 · What changed');
});
