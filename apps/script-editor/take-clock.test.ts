// The time of a take, and the watch for silence.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeSilenceWatch, makeTakeClock, secondsLeft } from './page/recording/take-clock.ts';

test('the clock of a take leaves the pauses out, and the remaining time shows near the limit', () => {
  const clock = makeTakeClock();
  clock.run(1_000);
  assert.equal(clock.ms(3_000), 2_000);
  clock.pause(3_000);
  assert.equal(clock.ms(60_000), 2_000);
  clock.run(60_000);
  assert.equal(clock.ms(61_000), 3_000);
  // The quarter of a second that is recorded after the end belongs to the time.
  const limits = { longestMs: 118_000, warnFromMs: 100_000, tailMs: 250 };
  assert.deepEqual([0, 99_749, 99_750, 116_751, 117_750, 119_000].map((ms) => secondsLeft(ms, limits)), [null, null, 18, 1, 0, 0]);
});

test('silence is said only when it lasts, and sound ends it', () => {
  const isSilent = makeSilenceWatch(3_000);
  assert.equal(isSilent(0, 1_000), false);
  assert.equal(isSilent(0.001, 3_999), false);
  assert.equal(isSilent(0, 4_000), true);
  assert.equal(isSilent(0.2, 4_100), false);
  assert.equal(isSilent(0, 7_000), false);
  assert.equal(isSilent(0, 7_100), true);
});
