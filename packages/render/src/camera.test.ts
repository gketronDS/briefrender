// SPIKE for the first demo; the planned render step replaces it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FULL_FRAME, cameraSegments, fitInside, sceneFrameCount, slideBoxToFrameBox, viewportAt, viewportFromBox } from './camera.ts';

test('a scene has max(1, round(duration * 30)) frames', () => {
  assert.equal(sceneFrameCount(4.615384615), 138);
  assert.equal(sceneFrameCount(0.001), 1);
});

test('camera segments tile the scene exactly, with gaps and an early end as holds', () => {
  const moves = [
    { kind: 'hold', box: null, start: 0, duration: 1 },
    { kind: 'zoom_in', box: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, start: 1.5, duration: 1 },
    { kind: 'zoom_out', box: null, start: 2.5, duration: 0.5 },
  ];
  const frameCount = sceneFrameCount(5);
  const segments = cameraSegments(moves, frameCount);
  assert.equal(segments[0]?.startFrame, 0);
  assert.equal(segments[segments.length - 1]?.endFrame, frameCount);
  for (let index = 1; index < segments.length; index += 1) {
    assert.equal(segments[index]?.startFrame, segments[index - 1]?.endFrame);
  }
  // Starts on the full frame, is zoomed in at the end of the zoom, back out at the end.
  assert.deepEqual(viewportAt(segments, 0), FULL_FRAME);
  assert.deepEqual(viewportAt(segments, 75), { zoom: 2, x: 0.25, y: 0.25 });
  assert.deepEqual(viewportAt(segments, frameCount - 1), FULL_FRAME);
});

test('moves are clamped to the scene and never start before the previous end', () => {
  const moves = [
    { kind: 'pan', box: { x: 0, y: 0, w: 0.5, h: 0.5 }, start: 0, duration: 2 },
    { kind: 'pan', box: null, start: 1, duration: 10 },
  ];
  const segments = cameraSegments(moves, 90);
  assert.deepEqual(
    segments.map((segment) => [segment.startFrame, segment.endFrame]),
    [
      [0, 60],
      [60, 90],
    ],
  );
});

test('viewport from a box: zoom from the larger side, window clamped inside the frame', () => {
  assert.deepEqual(viewportFromBox(null), FULL_FRAME);
  assert.deepEqual(viewportFromBox({ x: 0.25, y: 0.25, w: 0.5, h: 0.25 }), { zoom: 2, x: 0.25, y: 0.125 });
  // A tiny box caps the zoom at 10; a box at the edge keeps the window inside.
  const corner = viewportFromBox({ x: 0.98, y: 0.98, w: 0.01, h: 0.01 });
  assert.equal(corner.zoom, 10);
  assert.ok(Math.abs(corner.x - 0.9) < 1e-9 && Math.abs(corner.y - 0.9) < 1e-9);
  // A box larger than the frame never zooms out past the full frame.
  assert.equal(viewportFromBox({ x: 0, y: 0, w: 1.2, h: 1 }).zoom, 1);
});

test('a 4:3 slide is fitted, not squashed, and its boxes map into the fitted area', () => {
  const fit = fitInside(1920, 1440, 1920, 1080);
  assert.deepEqual(fit, { x: 240, y: 0, width: 1440, height: 1080 });
  const whole = slideBoxToFrameBox({ x: 0, y: 0, w: 1, h: 1 }, fit, 1920, 1080);
  assert.deepEqual(whole, { x: 0.125, y: 0, w: 0.75, h: 1 });
});
