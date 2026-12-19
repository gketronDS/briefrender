import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleRenderManifest } from '../../contracts/src/testing/sample-render-manifest.ts';
import type { Rect } from '../../contracts/src/render-manifest.ts';
import { captionLayout, frameAt, watermarkLayout } from './frame-at.ts';

const WIDTH = 1920;
const HEIGHT = 1080;

function near(actual: number, expected: number, label: string): void {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${label}: ${actual} is not ${expected}`);
}

function assertBandPixels(band: Rect, expected: { x: number; y: number; w: number; h: number }): void {
  near(band.x * WIDTH, expected.x, 'band x');
  near(band.y * HEIGHT, expected.y, 'band y');
  near(band.w * WIDTH, expected.w, 'band w');
  near(band.h * HEIGHT, expected.h, 'band h');
}

function cue(index: number) {
  const found = sampleRenderManifest().captions.cues[index];
  assert.ok(found !== undefined);
  return found;
}

test('frame 0 shows scene 1 at full frame with cue 1', () => {
  const view = frameAt(sampleRenderManifest(), 0);
  assert.equal(view.sceneId, 'scn_01');
  assert.equal(view.sceneFrame, 0);
  assert.deepStrictEqual(view.shownRect, { x: 0, y: 0, w: 1, h: 1 });
  assert.equal(view.caption?.cueIndex, 1);
});

test('frame 45 is half way through the zoom and shows cue 2', () => {
  const view = frameAt(sampleRenderManifest(), 45);
  assert.deepStrictEqual(view.viewport, { zoom: 1.5, x: 0.125, y: 0.125 });
  assert.equal(view.shownRect.w, 1 / 1.5);
  assert.equal(view.caption?.cueIndex, 2);
});

test('frame 60 is the first frame of scene 2', () => {
  const view = frameAt(sampleRenderManifest(), 60);
  assert.equal(view.sceneIndex, 1);
  assert.equal(view.sceneFrame, 0);
  assert.deepStrictEqual(view.pictureRect, { x: 0.125, y: 0, w: 0.75, h: 1 });
  assert.equal(view.caption, null);
});

test('frames outside the video are a RangeError', () => {
  for (const frame of [-1, 90, 1.5]) {
    assert.throws(() => frameAt(sampleRenderManifest(), frame), RangeError);
  }
});

test('captionLayout of cue 1', () => {
  const view = captionLayout(sampleRenderManifest(), cue(0));
  assertBandPixels(view.band, { x: 718.96875, y: 930, w: 482.0625, h: 96 });
  near((view.lines[0]?.baselineY ?? 0) * HEIGHT, 995.4609375, 'baseline');
  near(view.fontSize * HEIGHT, 48, 'font size');
  assert.equal(view.lines[0]?.centerX, 0.5);
});

test('captionLayout of cue 2', () => {
  const view = captionLayout(sampleRenderManifest(), cue(1));
  assertBandPixels(view.band, { x: 721.46484375, y: 867.6, w: 477.0703125, h: 158.4 });
  near((view.lines[0]?.baselineY ?? 0) * HEIGHT, 933.0609375, 'baseline 1');
  near((view.lines[1]?.baselineY ?? 0) * HEIGHT, 995.4609375, 'baseline 2');
});

test('watermarkLayout of Made with Briefrender', () => {
  const manifest = sampleRenderManifest();
  manifest.watermark = {
    text: 'Made with Briefrender',
    width_em: 10.79248046875,
    font_size: 1 / 45,
    padding_em: 0.3,
    right_edge: 0.985,
    bottom_edge: 0.985,
    text_opacity: 0.8,
    band_opacity: 0.4,
  };
  const view = watermarkLayout(manifest);
  assert.ok(view !== null);
  assertBandPixels(view.band, { x: 1617.78046875, y: 1020.3609375, w: 273.41953125, h: 43.4390625 });
  near(view.rightX * WIDTH, 1884, 'right x');
  near(view.baselineY * HEIGHT, 1050.8109375, 'baseline');
});

test('no watermark gives null', () => {
  assert.equal(watermarkLayout(sampleRenderManifest()), null);
});
