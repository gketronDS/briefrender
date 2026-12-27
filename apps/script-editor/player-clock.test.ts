// The player's arithmetic: from the time of the sound to a frame, and from a frame to a place.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RenderManifest } from '../../packages/contracts/src/render-manifest.ts';
import { clipPartFrom, frameAtTime, frameOfPlace, placeOf, placeText, sceneIndexAt, timeOfFrame } from './page/player/player-clock.ts';

function manifestOf(lengths: Record<string, number>): RenderManifest {
  let firstFrame = 0;
  const scenes = Object.entries(lengths).map(([id, frameCount]) => {
    const scene = { id, first_frame: firstFrame, frame_count: frameCount };
    firstFrame += frameCount;
    return scene;
  });
  return { scenes, total_frames: firstFrame } as unknown as RenderManifest;
}

test('the frame follows the clock, and never comes before the frame it started on', () => {
  const clock = { startFrame: 100, startedAt: 5 };
  assert.equal(frameAtTime(clock, 4.9), 100, 'before the sound is heard');
  assert.equal(frameAtTime(clock, 5), 100);
  assert.equal(frameAtTime(clock, 5.03), 100);
  assert.equal(frameAtTime(clock, 5.04), 101);
  assert.equal(frameAtTime(clock, 65.001), 1_900);
  assert.equal(timeOfFrame(clock, 130), 6);
});

test('a frame belongs to the scene it stands in', () => {
  const manifest = manifestOf({ a: 30, b: 1, c: 60 });
  assert.deepEqual([0, 29, 30, 31, 90].map((frame) => sceneIndexAt(manifest, frame)), [0, 0, 1, 2, 2]);
});

test('a clip starts with its scene, or as far in as the frame is', () => {
  const scene = { first_frame: 60, audio: { path: 'a.wav', sha256: '', duration_ms: 1_500 } };
  assert.deepEqual(clipPartFrom(scene, 60), { offset: 0, duration: 1.5 });
  assert.deepEqual(clipPartFrom(scene, 90), { offset: 1, duration: 0.5 });
  assert.equal(clipPartFrom(scene, 105), null, 'the clip is over and the scene goes on in silence');
  assert.equal(clipPartFrom({ first_frame: 60 }, 60), null);
});

test('a place is kept in another video: by scene and offset, within what is there', () => {
  const place = placeOf(manifestOf({ a: 30, b: 60, c: 30 }), 80);
  assert.deepEqual(place, { sceneId: 'b', sceneFrame: 50, frame: 80 });
  assert.equal(frameOfPlace(manifestOf({ a: 90, b: 60 }), place), 140);
  assert.equal(frameOfPlace(manifestOf({ b: 20, a: 90 }), place), 19, 'the scene is shorter now');
  assert.equal(frameOfPlace(manifestOf({ a: 90, c: 90 }), place), 80, 'the scene is gone');
  assert.equal(frameOfPlace(manifestOf({ a: 10 }), place), 9);
});

test('the place in words', () => {
  const manifest = manifestOf({ a: 300, b: 1_600 });
  assert.equal(placeText(manifest, 0), 'Scene 1 of 2, 0:00 of 1:03');
  assert.equal(placeText(manifest, 375), 'Scene 2 of 2, 0:12 of 1:03');
  assert.equal(placeText(manifest, 1_899), 'Scene 2 of 2, 1:03 of 1:03');
  // 5.97 seconds, which the rest of the page calls 6.0 s.
  const almostSix = manifestOf({ a: 179 });
  assert.equal(placeText(almostSix, 177), 'Scene 1 of 1, 0:05 of 0:06');
  assert.equal(placeText(almostSix, 178), 'Scene 1 of 1, 0:06 of 0:06');
});
