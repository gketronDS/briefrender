// The one place that turns fractions of the frame into whole pixels.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SlideDrawing } from '../../contracts/src/render-manifest.ts';
import { sampleRenderManifest } from '../../contracts/src/testing/sample-render-manifest.ts';
import { captionLayout, watermarkLayout } from './frame-at.ts';
import { captionPixels, drawingPixels, pictureFit, watermarkPixels } from './frame-pixels.ts';

const HD = { width: 1920, height: 1080 };

test('a picture is fitted to whole pixels', () => {
  assert.deepEqual(pictureFit({ x: 0.125, y: 0, w: 0.75, h: 1 }, HD), { x: 240, y: 0, width: 1440, height: 1080 });
  // The width is rounded by itself: 100.4 px from 0.4 px on is 100 px wide, not 101.
  assert.deepEqual(pictureFit({ x: 0.4 / 1920, y: 0, w: 100.4 / 1920, h: 1 }, HD), { x: 0, y: 0, width: 100, height: 1080 });
});

test('boxes of a drawing that touch still touch, and none is empty', () => {
  const drawing: SlideDrawing = {
    background_color: '#ffffff',
    rectangles: [
      { x: 0, y: 0, w: 100.4 / 1920, h: 0, color: '#112233' },
      { x: 100.4 / 1920, y: 0, w: 0.4 / 1920, h: 0.5, color: '#445566' },
    ],
    pictures: [{ picture: { path: 'page.png', sha256: '1'.repeat(64), width_px: 3, height_px: 1 }, rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.1004 } }],
    texts: [{ text: 'Hi', font_file: 'A.ttf', font_size: 0.05, color: '#000000', align: 'center', x: 0.5, baseline_y: 0.1004 }],
    logo: { picture: { path: 'logo.png', sha256: '0'.repeat(64), width_px: 2, height_px: 1 }, rect: { x: 0.9, y: 0.9, w: 0.1, h: 0.05 } },
  };
  assert.deepEqual(drawingPixels(drawing, HD), {
    backgroundColor: '#ffffff',
    boxes: [
      { x: 0, y: 0, width: 100, height: 1, color: '#112233' },
      { x: 100, y: 0, width: 1, height: 540, color: '#445566' },
    ],
    texts: [{ text: 'Hi', fontFile: 'A.ttf', fontSizePx: 54, color: '#000000', align: 'center', x: 960, baselineY: 108 }],
    pictures: [{ x: 192, y: 216, width: 576, height: 108 }],
    logo: { x: 1728, y: 972, width: 192, height: 54 },
  });
});

test('a caption and the watermark keep their places, rounded', () => {
  const manifest = sampleRenderManifest();
  const cue = manifest.captions.cues[0];
  assert.ok(cue !== undefined);
  const layout = captionLayout(manifest, cue);
  const caption = captionPixels(layout, HD);
  assert.equal(caption.fontSizePx, Math.round(layout.fontSize * 1080));
  assert.deepEqual(caption.band, pictureFit(layout.band, HD));
  assert.deepEqual(caption.lines, layout.lines.map((line) => ({ text: line.text, centerX: 960, baselineY: Math.round(line.baselineY * 1080) })));

  const view = watermarkLayout({ ...manifest, watermark: { text: 'Draft', width_em: 3, font_size: 1 / 45, padding_em: 0.3, text_opacity: 0.8, band_opacity: 0.4 } });
  assert.ok(view !== null);
  const watermark = watermarkPixels(view, HD);
  assert.deepEqual(watermark, { band: pictureFit(view.band, HD), fontSizePx: 24, rightX: Math.round(view.rightX * 1920), baselineY: Math.round(view.baselineY * 1080) });
});
