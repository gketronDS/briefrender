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
    text_opacity: 0.8,
    band_opacity: 0.4,
  };
  const view = watermarkLayout(manifest);
  assert.ok(view !== null);
  // Right edge on the side margin (0.95 x 1920 = 1824 px); top 0.005 below the caption band's
  // bottom (0.955 x 1080 = 1031.4 px); the band ends at 1074.84 px, inside the frame.
  assertBandPixels(view.band, { x: 1550.58046875, y: 1031.4, w: 273.41953125, h: 43.4390625 });
  near(view.rightX * WIDTH, 1816.8, 'right x');
  near(view.baselineY * HEIGHT, 1061.85, 'baseline');
});

test('no watermark gives null', () => {
  assert.equal(watermarkLayout(sampleRenderManifest()), null);
});

// Pixels as the lowering makes them: each of x, y, width and height rounded on its own.
function pixelRect(rect: Rect, width: number, height: number) {
  return {
    left: Math.round(rect.x * width),
    top: Math.round(rect.y * height),
    right: Math.round(rect.x * width) + Math.round(rect.w * width),
    bottom: Math.round(rect.y * height) + Math.round(rect.h * height),
  };
}

test('the caption band and the watermark band never intersect', () => {
  const manifest = sampleRenderManifest();
  // The longest watermark the compiler accepts (24 em).
  manifest.watermark = {
    text: 'W',
    width_em: 24,
    font_size: 1 / 45,
    padding_em: 0.3,
    text_opacity: 0.8,
    band_opacity: 0.4,
  };
  const style = manifest.captions.style;
  const widestLine = { text: 'W', width_em: style.max_line_width_em };
  const oneLineCue = { index: 1, scene_id: 'scn_01', start_frame: 0, end_frame: 45, lines: [widestLine] };
  const twoLineCue = { ...oneLineCue, lines: [widestLine, widestLine] };
  const watermark = watermarkLayout(manifest);
  assert.ok(watermark !== null);
  for (const cueToDraw of [oneLineCue, twoLineCue]) {
    const caption = captionLayout(manifest, cueToDraw);
    // In fractions: the watermark band starts below the caption band, which ends on the margin.
    assert.ok(watermark.band.y > caption.band.y + caption.band.h, `${watermark.band.y} is not below ${caption.band.y + caption.band.h}`);
    for (const [width, height] of [[1920, 1080], [1280, 720]] as const) {
      const captionPixels = pixelRect(caption.band, width, height);
      const watermarkPixels = pixelRect(watermark.band, width, height);
      const label = `${height}p, ${cueToDraw.lines.length} line(s): caption ${JSON.stringify(captionPixels)}, watermark ${JSON.stringify(watermarkPixels)}`;
      // Wholly below the caption band, inside the side margin and inside the frame.
      assert.ok(watermarkPixels.top > captionPixels.bottom, label);
      assert.ok(watermarkPixels.right <= Math.round((1 - style.safe_margin) * width), label);
      assert.ok(watermarkPixels.bottom <= height, label);
      assert.ok(watermarkPixels.left >= 0, label);
    }
  }
});
