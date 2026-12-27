import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roundHalfToEven, sceneFrameCount } from './frame-time.ts';
import { readCameraCases } from './testing/camera-cases.ts';

test('every recorded scene_frames case matches the reference', async (t) => {
  const cases = await readCameraCases();
  for (const recorded of cases.scene_frames) {
    await t.test(recorded.name, () => {
      assert.equal(sceneFrameCount(recorded.input.duration), recorded.output);
    });
  }
});

test('roundHalfToEven rounds like Python', () => {
  assert.equal(roundHalfToEven(37.5), 38);
  assert.equal(roundHalfToEven(22.5), 22);
  assert.equal(roundHalfToEven(-2.5), -2);
  assert.equal(roundHalfToEven(2.4999999999999996), 2);
  assert.equal(roundHalfToEven(Infinity), Infinity);
});
