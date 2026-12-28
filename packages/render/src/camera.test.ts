import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleRenderManifest } from '../../contracts/src/testing/sample-render-manifest.ts';
import { boxAboveCaptions, cameraTimeline, FULL_FRAME, shownRect, viewportAt, viewportForBox } from './camera.ts';
import type { TimedMove } from './camera.ts';
import { readCameraCases, toManifestSegments } from './testing/camera-cases.ts';

function scn01Segments() {
  const scene = sampleRenderManifest().scenes[0];
  assert.ok(scene !== undefined);
  return scene.camera.segments;
}

test('every recorded viewport case matches the reference', async (t) => {
  const cases = await readCameraCases();
  for (const recorded of cases.viewport) {
    await t.test(recorded.name, () => {
      assert.deepStrictEqual(viewportForBox(recorded.input), recorded.output);
    });
  }
});

test('every recorded timeline case matches the reference', async (t) => {
  const cases = await readCameraCases();
  for (const recorded of cases.timeline) {
    await t.test(recorded.name, () => {
      const moves: TimedMove[] = recorded.input.moves.map((move) => ({
        kind: move.kind,
        box: move.bbox,
        start: move.start,
        duration: move.duration,
      }));
      const segments = cameraTimeline(moves, recorded.output.total_frames);
      assert.deepStrictEqual(segments, toManifestSegments(recorded.output.segments));
    });
  }
});

test('viewportAt starts each segment at from and never reaches to inside it', () => {
  const segments = scn01Segments();
  assert.deepStrictEqual(viewportAt(segments, 30), FULL_FRAME);
  assert.deepStrictEqual(viewportAt(segments, 45), { zoom: 1.5, x: 0.125, y: 0.125 });
  const lastFrame = viewportAt(segments, 59);
  assert.ok(Math.abs(lastFrame.zoom - (1 + 29 / 30)) < 1e-12);
});

test('viewportAt refuses frame 60 and frame 1.5', () => {
  const segments = scn01Segments();
  assert.throws(() => viewportAt(segments, 60), RangeError);
  assert.throws(() => viewportAt(segments, 1.5), RangeError);
});

test('a move starting at 1e308 seconds is clamped to the scene end', () => {
  const moves: TimedMove[] = [{ kind: 'zoom_in', box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, start: 1e308, duration: 1 }];
  const segments = cameraTimeline(moves, 30);
  assert.deepStrictEqual(segments, [{ scene_start_frame: 0, scene_end_frame: 30, from: FULL_FRAME, to: FULL_FRAME }]);
});

test('shownRect of zoom 2 is half the frame', () => {
  assert.deepStrictEqual(shownRect({ zoom: 2, x: 0.25, y: 0.5 }), { x: 0.25, y: 0.5, w: 0.5, h: 0.5 });
});

test('a box that would end under the captions is kept above them, and any other box is not changed', () => {
  // The half slide that a picture fills, down to the caption area.
  const low = { x: 0.05, y: 0.3, w: 0.39, h: 0.5 };
  const lowerEdge = (box: typeof low) => {
    const viewport = viewportForBox(box);
    return (low.y + low.h - viewport.y) * viewport.zoom;
  };
  assert.ok(lowerEdge(low) > 0.8);
  assert.ok(lowerEdge(boxAboveCaptions(low)) <= 0.8 + 1e-6);
  const high = { x: 0.05, y: 0.1, w: 0.9, h: 0.1 };
  assert.equal(boxAboveCaptions(high), high);
});
