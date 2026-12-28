import assert from 'node:assert/strict';
import { test } from 'node:test';
import { largestCaptionBandTop } from '../../contracts/src/render-manifest.ts';
import type { RenderManifest } from '../../contracts/src/render-manifest.ts';
import { sampleRenderManifest } from '../../contracts/src/testing/sample-render-manifest.ts';
import { CAPTION_STYLE } from './captions.ts';
import { captionLayout, frameAt, watermarkLayout } from './frame-at.ts';
import { captionPixels, presenterPixels, watermarkPixels } from './frame-pixels.ts';
import type { PixelBox } from './frame-pixels.ts';
import { PRESENTER_CORNERS, PRESENTER_SIZES, presenterCrop, presenterRect } from './presenter-layout.ts';

const FULL_HD = { width: 1920, height: 1080 };
const HD = { width: 1280, height: 720 };

// The sample manifest with a speaker in its first scene of 60 frames.
function manifestWithFace(durationMs: number, widthPx = 1280, heightPx = 720): RenderManifest {
  const manifest = sampleRenderManifest();
  const scene = manifest.scenes[0];
  assert.ok(scene !== undefined);
  scene.presenter = {
    path: 'take-1.mp4',
    sha256: 'd'.repeat(64),
    duration_ms: durationMs,
    width_px: widthPx,
    height_px: heightPx,
    crop: presenterCrop(widthPx, heightPx),
    rect: presenterRect('bottom_right', 'medium', CAPTION_STYLE),
  };
  return manifest;
}

function faceBox(manifest: RenderManifest, size: { width: number; height: number }) {
  const view = frameAt(manifest, 0).presenter;
  assert.ok(view !== null);
  return presenterPixels(view, size);
}

test('the middle square of a wide, a 4:3, a tall and a square camera picture is shown', () => {
  assert.deepEqual(presenterCrop(1280, 720), { x: 0.21875, y: 0, w: 0.5625, h: 1 });
  assert.deepEqual(presenterCrop(960, 720), { x: 0.125, y: 0, w: 0.75, h: 1 });
  assert.deepEqual(presenterCrop(720, 720), { x: 0, y: 0, w: 1, h: 1 });
  const tall = presenterCrop(404, 720);
  assert.deepEqual([tall.x, tall.w, tall.h], [0, 1, 404 / 720]);
  assert.equal(tall.y, (1 - 404 / 720) / 2);
});

test('each corner keeps the safe margin, and the bottom ones stay above the captions', () => {
  for (const [size, side] of [['small', 0.22], ['medium', 0.3], ['large', 0.38]] as const) {
    for (const corner of PRESENTER_CORNERS) {
      const rect = presenterRect(corner, size, CAPTION_STYLE);
      assert.equal(rect.h, side);
      // A square in pixels: the frame is 16:9.
      assert.equal(rect.w, (side * 9) / 16);
      const outerX = corner.endsWith('left') ? rect.x : 1 - rect.x - rect.w;
      assert.ok(Math.abs(outerX - 0.05) < 1e-9, corner);
      if (corner.startsWith('top')) {
        assert.equal(rect.y, 0.05);
      } else {
        const gap = largestCaptionBandTop(CAPTION_STYLE) - rect.y - rect.h;
        assert.ok(gap > 0 && gap < 0.01, `${corner}: ${gap}`);
      }
    }
  }
});

function overlap(a: PixelBox, b: PixelBox): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test('in whole pixels the face is an even square, clear of the widest captions and watermark', () => {
  const widestLine = { text: 'W', width_em: CAPTION_STYLE.max_line_width_em };
  for (const corner of PRESENTER_CORNERS) {
    for (const size of PRESENTER_SIZES) {
      const manifest = manifestWithFace(1000);
      const presenter = manifest.scenes[0]?.presenter;
      assert.ok(presenter !== undefined);
      presenter.rect = presenterRect(corner, size, CAPTION_STYLE);
      manifest.watermark = { text: 'W', width_em: 24, font_size: 1 / 45, padding_em: 0.3, text_opacity: 0.8, band_opacity: 0.4 };
      const caption = captionLayout(manifest, { index: 1, scene_id: 'scn_01', start_frame: 0, end_frame: 45, lines: [widestLine, widestLine] });
      const watermark = watermarkLayout(manifest);
      assert.ok(watermark !== null);
      for (const frame of [FULL_HD, HD]) {
        const { target } = faceBox(manifest, frame);
        const label = `${corner} ${size} ${frame.height}: ${JSON.stringify(target)}`;
        assert.equal(target.width, target.height, label);
        assert.ok([target.x, target.y, target.width].every((value) => value % 2 === 0), label);
        assert.ok(!overlap(target, captionPixels(caption, frame).band), label);
        assert.ok(!overlap(target, watermarkPixels(watermark, frame).band), label);
      }
    }
  }
});

test('the medium face, bottom right, is on these pixels', () => {
  assert.deepEqual(faceBox(manifestWithFace(1000), FULL_HD), {
    source: { x: 280, y: 0, width: 720, height: 720 },
    target: { x: 1500, y: 538, width: 324, height: 324 },
  });
  // The middle of a 406 x 720 picture starts at 157; colours are stored for 2 x 2 pixels.
  assert.deepEqual(faceBox(manifestWithFace(1000, 406, 720), HD).source, { x: 0, y: 158, width: 406, height: 406 });
});

test('scene frame k shows picture k, and the last picture is held', () => {
  // 1000 ms is 30 pictures; the scene has 60 frames.
  const manifest = manifestWithFace(1000);
  const shown = [0, 1, 29, 30, 59].map((frame) => frameAt(manifest, frame).presenter?.pictureIndex);
  assert.deepEqual(shown, [0, 1, 29, 29, 29]);
  // The camera moves from frame 30 on; the face stays where it is.
  assert.deepEqual(frameAt(manifest, 45).presenter?.rect, frameAt(manifest, 0).presenter?.rect);
  assert.equal(frameAt(manifest, 60).presenter, null);
  // One picture at least, however short the file says it is; every count comes back from its length.
  assert.equal(frameAt(manifestWithFace(1), 5).presenter?.pictureIndex, 0);
  for (const count of [1, 2, 31, 58]) {
    assert.equal(frameAt(manifestWithFace(Math.round((count * 1000) / 30)), 59).presenter?.pictureIndex, count - 1);
  }
});
