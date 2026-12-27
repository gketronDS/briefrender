// The speaker's face beside the sound: which camera picture is shown when.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeFakeFace } from './testing/fake-face.ts';

function openFace(lastPicture = 100) {
  const fake = makeFakeFace(lastPicture);
  fake.browser.onOpen();
  fake.present(0);
  return fake;
}

// ── Standing still ───────────────────────────────────────────────────────────

test('it waits for the video to open, then jumps to the first picture that is needed', () => {
  const fake = makeFakeFace(100);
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

// ── Moving with the sound ────────────────────────────────────────────────────

test('it starts when the sound reaches its picture, and shows the pictures as they come', () => {
  const fake = openFace();
  // The scene is still to come.
  fake.face.follow({ pictureIndex: 0, soundAt: -0.5 });
  assert.equal(fake.video.isPlaying, false);
  fake.face.follow({ pictureIndex: 0, soundAt: 0 });
  assert.equal(fake.video.isPlaying, true);
  fake.present(1);
  fake.present(2);
  assert.deepEqual([fake.seen, fake.jumps], [[0, 1, 2], [0]]);
  fake.still(2);
  assert.deepEqual([fake.video.isPlaying, fake.jumps], [false, [0]]);
});

test('a small drift changes its speed, a large one makes it jump', () => {
  const fake = openFace();
  const rateWhenAheadBy = (seconds: number) => {
    // A quarter of a picture behind the sound is where it should be.
    fake.video.position = 50.25 / 30 + seconds;
    fake.playing(50);
    return fake.video.rate;
  };
  assert.deepEqual([0, 0.01, 0.05, -0.05, -0.1, 0.2].map(rateWhenAheadBy), [1, 1, 0.8, 1.2, 1.4, 0.5]);
  assert.deepEqual(fake.jumps, [0]);
  rateWhenAheadBy(-0.4);
  rateWhenAheadBy(-0.4);
  assert.deepEqual(fake.jumps, [0, 50], 'and waits for that jump to end');
  fake.browser.onSeeked();
  assert.equal(rateWhenAheadBy(-0.1), 1.4);
});

test('a picture from before a jump, or after the last one, is not shown', () => {
  const fake = openFace(60);
  fake.playing(50);
  for (const index of [10, 49, 50, 58, 61]) {
    fake.present(index);
  }
  assert.deepEqual(fake.seen, [0, 49, 50, 58]);
  // The last picture is held.
  fake.playing(60);
  assert.deepEqual([fake.video.isPlaying, fake.jumps.at(-1)], [false, 60]);
});

test('in a hidden tab the video rests, and it catches up afterwards', () => {
  const fake = openFace();
  fake.playing(1);
  fake.page.isHidden = true;
  fake.playing(50);
  assert.deepEqual([fake.video.isPlaying, fake.jumps], [false, [0]]);
  fake.page.isHidden = false;
  fake.playing(60);
  assert.deepEqual([fake.video.isPlaying, fake.jumps], [true, [0, 60]]);
});
