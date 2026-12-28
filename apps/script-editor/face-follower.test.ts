// The speaker's face beside the sound: which camera picture is shown when, and when it gives up.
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

test('the end of an older jump does not end a newer one to the same picture', () => {
  const fake = openFace();
  fake.still(10);
  fake.browser.onSeeked();
  fake.present(10);
  fake.still(11);
  fake.present(11);
  fake.still(10);
  fake.wait(0.1);
  assert.deepEqual(fake.seen, [0, 10, 11], 'the video is still on its way back');
  fake.present(10);
  assert.deepEqual(fake.seen, [0, 10, 11, 10]);
});

test('the end of a jump made while it plays does not end a later one', () => {
  const fake = openFace();
  fake.playing(50);
  fake.browser.onSeeked();
  fake.still(50);
  fake.wait(0.1);
  assert.deepEqual([fake.jumps, fake.seen], [[0, 50, 50], [0]]);
  fake.present(50);
  assert.deepEqual(fake.seen, [0, 50]);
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

// ── Trouble ──────────────────────────────────────────────────────────────────

const NOT_LOADED = "The camera video of scene 2 could not be loaded, so the speaker's face is missing here. Pause and press Play to try again.";

test('a file that fails gives up the face, says why, and closes the video', () => {
  for (const [canTryAgain, sentence] of [[true, NOT_LOADED], [false, "This browser cannot play the camera video of scene 2, so the speaker's face is missing here. The video has it."]] as const) {
    const fake = openFace();
    fake.browser.onFailure(canTryAgain);
    assert.deepEqual([fake.face.shown(), fake.face.problem(), fake.seen, fake.video.isClosed], [null, { sentence, canTryAgain }, [0, sentence], true]);
  }
});

test('a file that never answers is given up after 5 seconds, at the start, on a jump and while it plays', () => {
  const never = makeFakeFace(100);
  never.wait(5);
  const jumping = openFace();
  jumping.still(10);
  jumping.wait(5);
  const stalled = openFace();
  stalled.playing(1);
  stalled.wait(60);
  assert.deepEqual(stalled.seen, [0], 'nothing was waited for');
  stalled.playing(5);
  stalled.wait(5);
  assert.deepEqual([never.seen, jumping.seen, stalled.seen], [[NOT_LOADED], [0, NOT_LOADED], [0, NOT_LOADED]]);
});

test('nobody waits in a hidden tab, nor for a face that was closed', () => {
  const hidden = makeFakeFace(100);
  hidden.page.isHidden = true;
  hidden.wait(5);
  assert.deepEqual(hidden.seen, []);
  hidden.page.isHidden = false;
  hidden.wait(5);
  assert.deepEqual(hidden.seen, [NOT_LOADED]);

  const closed = openFace();
  closed.still(10);
  closed.face.close();
  closed.wait(60);
  closed.browser.onFailure(true);
  closed.present(10);
  closed.still(20);
  assert.deepEqual([closed.seen, closed.jumps], [[0], [0, 10]]);
});

test('it gives up a jump that never ends, also when an older picture came meanwhile', () => {
  const fake = makeFakeFace(100);
  fake.still(40);
  fake.browser.onOpen();
  fake.present(0);
  fake.wait(5);
  assert.match(fake.face.problem()?.sentence ?? '', /could not be loaded/);
  assert.equal(fake.video.isClosed, true);
});

test('it does not give up a face that is back at the picture it shows', () => {
  const fake = openFace();
  fake.playing(5);
  fake.still(0);
  fake.wait(60);
  assert.deepEqual([fake.face.problem(), fake.face.shown()?.index], [null, 0]);
});
