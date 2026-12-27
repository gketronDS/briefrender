// What the player puts on its canvas, in which order and on which pixels.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RenderManifest } from '../../packages/contracts/src/render-manifest.ts';
import { sampleRenderManifest } from '../../packages/contracts/src/testing/sample-render-manifest.ts';
import { lowerManifest } from '../../packages/render/src/ffmpeg/lower.ts';
import { paintFrame } from './page/player/frame-painter.ts';
import { VIDEO_SIZE } from './page/player/slide-canvas.ts';

// Writes down what is drawn, in order.
function paintedOn(manifest: RenderManifest, frame: number): unknown[][] {
  const calls: unknown[][] = [];
  const context = {
    drawImage: (_slide: unknown, ...place: number[]) => calls.push(['slide', ...place]),
    fillRect: (...box: number[]) => calls.push(['band', ...box]),
    // Every line is 101 pixels wide here.
    measureText: () => ({ width: 101 }),
    fillText: (...text: unknown[]) => calls.push(['text', ...text]),
  };
  paintFrame(context as unknown as CanvasRenderingContext2D, manifest, frame, {} as CanvasImageSource);
  return calls;
}

const watermark = { text: 'Draft', width_em: 3, font_size: 1 / 45, padding_em: 0.3, text_opacity: 0.8, band_opacity: 0.4 };
const manifest: RenderManifest = { ...sampleRenderManifest(), watermark };
const [cue] = manifest.captions.cues;

test('the camera, then the caption, then the watermark, on the pixels that FFmpeg gets', () => {
  assert.ok(cue !== undefined);
  const [slide, ...above] = paintedOn(manifest, cue.start_frame);
  assert.equal(slide?.[0], 'slide');
  assert.deepEqual(slide?.slice(5), [0, 0, 1920, 1080]);
  const plan = lowerManifest(manifest, VIDEO_SIZE);
  const shownThen = plan.overlays.filter((overlay) => overlay.firstFrame === null || overlay.firstFrame === cue.start_frame);
  const texts = new Map(plan.textFiles.map((file) => [file.name, file.text]));
  const expected = shownThen.map((overlay) => {
    if (overlay.kind === 'band') {
      return ['band', overlay.x, overlay.y, overlay.width, overlay.height];
    }
    // FFmpeg takes the whole pixel to the left of where a centred line would begin.
    const left = overlay.anchor === 'center' ? Math.floor(overlay.anchorX - 101 / 2) : overlay.anchorX - 101;
    return ['text', texts.get(overlay.textFile), left, overlay.baselineY];
  });
  assert.ok(expected.length >= 4);
  assert.deepEqual(above, expected);
});

test('captions that are not burned in are not drawn', () => {
  const captions = { ...manifest.captions, burned_in: false };
  const drawn = paintedOn({ ...manifest, captions, watermark: null }, cue?.start_frame ?? 0);
  assert.deepEqual(drawn.map(([kind]) => kind), ['slide']);
});

test('the camera window is the shown part of the slide, with no shift of its own', () => {
  const [scene] = manifest.scenes;
  assert.ok(scene !== undefined);
  const still = { zoom: 4, x: 0.25, y: 0.5 };
  const camera = { interpolation: 'linear' as const, segments: [{ scene_start_frame: 0, scene_end_frame: scene.frame_count, from: still, to: still }] };
  const [slide] = paintedOn({ ...manifest, scenes: [{ ...scene, camera }, ...manifest.scenes.slice(1)] }, 0);
  assert.deepEqual(slide, ['slide', 480, 540, 480, 270, 0, 0, 1920, 1080]);
});
