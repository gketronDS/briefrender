import assert from 'node:assert/strict';
import { test } from 'node:test';
import { framesForAudio } from './scene-timing.ts';

test('audio is rounded up to whole frames, plus the 6-frame tail', () => {
  assert.equal(framesForAudio(1000), 30 + 6);
  assert.equal(framesForAudio(1001), 31 + 6);
  assert.equal(framesForAudio(1033), 31 + 6);
  assert.equal(framesForAudio(1034), 32 + 6);
  assert.equal(framesForAudio(1), 1 + 6);
});
