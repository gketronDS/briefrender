// The speaker's face beside the sound: which camera picture is shown when.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeFakeFace } from './testing/fake-face.ts';

function openFace() {
  const fake = makeFakeFace();
  fake.browser.onOpen();
  fake.present(0);
  return fake;
}

// ── Standing still ───────────────────────────────────────────────────────────

test('it waits for the video to open, then jumps to the first picture that is needed', () => {
  const fake = makeFakeFace();
  fake.still(40);
  assert.deepEqual([fake.jumps, fake.face.shown()], [[], null]);
  fake.browser.onOpen();
  assert.deepEqual(fake.jumps, [40]);
  // The browser shows the start of the file first.
  fake.present(0);
  assert.deepEqual(fake.seen, []);
  fake.present(40);
  assert.deepEqual([fake.seen, fake.face.shown()], [[40], { index: 40, picture: 'at 1.35' }]);
});

test('the slider: one jump at a time, the last wish wins, and older pictures are not shown', () => {
  const fake = openFace();
  for (const wished of [10, 20, 30, 40]) {
    fake.still(wished);
  }
  assert.deepEqual(fake.jumps, [0, 10]);
  fake.present(10);
  assert.deepEqual([fake.jumps, fake.seen], [[0, 10, 40], [0]]);
  fake.present(40);
  assert.deepEqual([fake.jumps, fake.seen], [[0, 10, 40], [0, 40]]);
  fake.still(40);
  assert.equal(fake.jumps.length, 3, 'it is there already');
});

test('back at the picture that is shown while a jump is under way', () => {
  const fake = openFace();
  fake.still(10);
  fake.still(0);
  fake.present(10);
  assert.deepEqual([fake.jumps, fake.seen], [[0, 10], [0]]);
});

test('a picture that the browser does not announce is taken soon after the jump has ended', () => {
  const fake = openFace();
  fake.still(10);
  fake.browser.onSeeked();
  assert.deepEqual(fake.seen, [0]);
  fake.wait(0.1);
  assert.deepEqual(fake.seen, [0, 10]);
});
