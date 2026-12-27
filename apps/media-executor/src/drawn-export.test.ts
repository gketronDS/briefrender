// Real exports of slides that FFmpeg draws itself: the pixels are where the manifest says and
// in its colours, text stays text, and the fonts are the pinned ones.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { drawnRenderManifest } from '../../../packages/contracts/src/testing/sample-drawing.ts';
import { DEFAULT_ENCODER_SETTINGS, OUTPUT_SIZES } from '../../../packages/render/src/ffmpeg/run-plan.ts';
import { CAPTION_FONT_PATH } from '../../../packages/render/src/font-metrics.ts';
import { drawingFontPin } from '../../../packages/render/src/slide/drawing-fonts.ts';
import { findFace } from '../../../packages/render/src/slide/text-fit.ts';
import { exportVideo } from './ffmpeg-export.ts';
import { decodeVideoFrame, inkBounds, pixelAt } from './testing/frame-pixels.ts';
import { assertFfmpegInstalled } from './testing/markers.ts';
import { pngOf } from './testing/png.ts';

await assertFfmpegInstalled();

const SIZE = OUTPUT_SIZES['720p'];
const LOGO_PATH = 'assets/logo.png';
const scratch = await mkdtemp(join(tmpdir(), 'drawn-export-test-'));
after(() => rm(scratch, { recursive: true, force: true }));
await mkdir(join(scratch, 'assets'));
const LOGO = pngOf(300, 90);
const LOGO_SHA256 = createHash('sha256').update(LOGO).digest('hex');
await writeFile(join(scratch, LOGO_PATH), LOGO);

// Two drawn scenes, the logo on both, no captions.
function twoDrawnScenes(): RenderManifest {
  const manifest = drawnRenderManifest();
  const first = manifest.scenes[0];
  assert.ok(first?.drawing !== undefined);
  first.drawing.logo = { picture: { path: LOGO_PATH, sha256: LOGO_SHA256, width_px: 300, height_px: 90 }, rect: { x: 0.8, y: 0.05, w: 0.1, h: 0.05 } };
  first.frame_count = 5;
  first.camera.segments = [{ scene_start_frame: 0, scene_end_frame: 5, from: { zoom: 1, x: 0, y: 0 }, to: { zoom: 1, x: 0, y: 0 } }];
  const second = { ...structuredClone(first), id: 'scn_02', first_frame: 5 };
  return {
    ...manifest,
    drawing_fonts: [drawingFontPin(findFace('Liberation Sans', 'bold'))],
    scenes: [first, second],
    total_frames: 10,
    captions: { ...manifest.captions, burned_in: false, cues: [] },
  };
}

function exportOf(manifest: RenderManifest, outputFileName: string) {
  return exportVideo({ jobFolder: scratch, manifest, size: SIZE, encoder: DEFAULT_ENCODER_SETTINGS, outputFileName, fontPath: CAPTION_FONT_PATH });
}

test('a drawn slide has its colours, boxes, texts and logo in place, in every scene', async () => {
  const exported = await exportOf(twoDrawnScenes(), 'drawn.mp4');
  assert.ok(exported.status === 'exported', JSON.stringify(exported));
  assert.equal(exported.probe.frames, 10);

  for (const frameNumber of [0, 9]) {
    const frame = await decodeVideoFrame(exported.videoPath, SIZE, frameNumber);
    // The rectangle is at x 64 to 192, y 360 to 540.
    assertColor(pixelAt(frame, 128, 450), [0xf2, 0xa3, 0x3a]);
    assertColor(pixelAt(frame, 128, 350), [0x10, 0x18, 0x20]);
    assertColor(pixelAt(frame, 128, 550), [0x10, 0x18, 0x20]);
    assertColor(pixelAt(frame, 1088, 54), [0x40, 0x40, 0x40]); // the logo

    // "Hello" at 72 px stands on the baseline at 216 and starts at 64.
    const hello = inkBounds(frame, '#101820', { x: 0, y: 100, width: 600, height: 160 });
    assert.ok(hello !== null);
    assert.ok(Math.abs(hello.bottom - 216) <= 3, `bottom ${hello.bottom}`);
    assert.ok(hello.left >= 62 && hello.left <= 74, `left ${hello.left}`);

    // The odd characters are drawn, centred on 640 (the two spaces before them shift the ink).
    const odd = inkBounds(frame, '#101820', { x: 0, y: 280, width: 1280, height: 65 });
    assert.ok(odd !== null && odd.right - odd.left > 300);
    assert.ok(Math.abs((odd.left - 20 + odd.right) / 2 - 640) <= 6, `from ${odd.left} to ${odd.right}`);
  }
});

function assertColor(actual: number[], expected: number[]): void {
  for (const [channel, value] of expected.entries()) {
    assert.ok(Math.abs((actual[channel] ?? 0) - value) <= 3, `${actual.join(',')} is not ${expected.join(',')}`);
  }
}

test('a slide font that is not the pinned one stops the export', async () => {
  const manifest = twoDrawnScenes();
  manifest.drawing_fonts = [{ file_name: 'LiberationSans-Bold.ttf', sha256: 'c'.repeat(64) }];
  const failed = await exportOf(manifest, 'font.mp4');
  assert.ok(failed.status === 'failed');
  assert.equal(failed.code, 'font_mismatch');
  assert.match(failed.message, /^The slide font file .*; restore packages\/render\/fonts\/LiberationSans-Bold\.ttf\. No video was written\.$/);
});

test('a missing logo stops the export', async () => {
  const manifest = twoDrawnScenes();
  for (const scene of manifest.scenes) scene.drawing!.logo!.picture.path = 'assets/gone.png';
  const failed = await exportOf(manifest, 'logo.mp4');
  assert.ok(failed.status === 'failed');
  assert.equal(failed.message, 'The picture assets/gone.png for the logo is missing from the job folder. No video was written.');
});

test('a logo that is not the one the manifest pins stops the export', async () => {
  const manifest = twoDrawnScenes();
  for (const scene of manifest.scenes) scene.drawing!.logo!.picture.sha256 = 'e'.repeat(64);
  const failed = await exportOf(manifest, 'changed-logo.mp4');
  assert.ok(failed.status === 'failed');
  assert.equal(failed.message, 'The picture assets/logo.png for the logo is not the one deck.json names (its sha256 is different); run brief again. No video was written.');
});
