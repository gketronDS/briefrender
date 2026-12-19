import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleRenderManifest } from '../../../contracts/src/testing/sample-render-manifest.ts';
import type { RenderManifest } from '../../../contracts/src/render-manifest.ts';
import { lowerManifest } from './lower.ts';
import { OUTPUT_SIZES } from './run-plan.ts';
import type { FfmpegRunPlan, Overlay } from './run-plan.ts';

function withWatermark(): RenderManifest {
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
  return manifest;
}

function bands(plan: FfmpegRunPlan): Extract<Overlay, { kind: 'band' }>[] {
  return plan.overlays.filter((overlay) => overlay.kind === 'band');
}

function texts(plan: FfmpegRunPlan): Extract<Overlay, { kind: 'text' }>[] {
  return plan.overlays.filter((overlay) => overlay.kind === 'text');
}

test('a still segment for a 4:3 picture is fitted and padded', () => {
  const plan = lowerManifest(sampleRenderManifest(), OUTPUT_SIZES['720p']);
  const scene = plan.scenes[1];
  assert.ok(scene !== undefined);
  assert.deepStrictEqual(scene.fit, { x: 160, y: 0, width: 960, height: 720 });
  assert.deepStrictEqual(scene.steps, [
    { kind: 'still', frames: 30, corners: { x0: 639.75, y0: 359.75, x1: 1279.75, y1: 359.75, x2: 639.75, y2: 719.75, x3: 1279.75, y3: 719.75 } },
  ]);
});

test('scene 1 has a still then a move', () => {
  const plan = lowerManifest(sampleRenderManifest(), OUTPUT_SIZES['720p']);
  const steps = plan.scenes[0]?.steps ?? [];
  assert.deepStrictEqual(steps.map((step) => step.kind), ['still', 'move']);
  assert.deepStrictEqual(steps.map((step) => step.frames), [30, 30]);
});

test('captions become bands and one text file per line', () => {
  const plan = lowerManifest(sampleRenderManifest(), OUTPUT_SIZES['1080p']);
  const firstBand = bands(plan)[0];
  assert.ok(firstBand !== undefined);
  assert.deepStrictEqual(
    { x: firstBand.x, y: firstBand.y, width: firstBand.width, height: firstBand.height, opacity: firstBand.opacity, firstFrame: firstBand.firstFrame, lastFrame: firstBand.lastFrame },
    { x: 719, y: 930, width: 482, height: 96, opacity: 0.75, firstFrame: 0, lastFrame: 44 },
  );
  const firstText = texts(plan)[0];
  assert.ok(firstText !== undefined);
  assert.equal(firstText.textFile, 'cue-0001-1.txt');
  assert.equal(firstText.anchorX, 960);
  assert.equal(firstText.baselineY, 995);
  assert.equal(firstText.fontSizePx, 48);
  assert.deepStrictEqual(plan.textFiles, [
    { name: 'cue-0001-1.txt', text: 'Revenue: 100% up' },
    { name: 'cue-0002-1.txt', text: 'Line one' },
    { name: 'cue-0002-2.txt', text: '"quoted" {braces}' },
  ]);
  // The band is drawn before its lines.
  assert.deepStrictEqual(plan.overlays.map((overlay) => overlay.kind), ['band', 'text', 'band', 'text', 'text']);
});

test('captions are drawn only when burned in', () => {
  const manifest = sampleRenderManifest();
  manifest.captions.burned_in = false;
  const plan = lowerManifest(manifest, OUTPUT_SIZES['1080p']);
  assert.deepStrictEqual(plan.overlays, []);
  assert.deepStrictEqual(plan.textFiles, []);
});

test('720p and 1080p come from the same fractions', () => {
  const small = lowerManifest(withWatermark(), OUTPUT_SIZES['720p']);
  const large = lowerManifest(withWatermark(), OUTPUT_SIZES['1080p']);
  const tolerance = 1 / 1280;
  bands(small).forEach((band, index) => {
    const other = bands(large)[index];
    assert.ok(other !== undefined);
    assert.ok(Math.abs(band.x / small.width - other.x / large.width) <= tolerance);
  });
  small.scenes.forEach((scene, sceneIndex) => {
    scene.steps.forEach((step, stepIndex) => {
      const other = large.scenes[sceneIndex]?.steps[stepIndex];
      if (step.kind === 'still' && other?.kind === 'still') {
        assert.ok(Math.abs(step.corners.x0 / small.width - other.corners.x0 / large.width) <= tolerance);
        assert.ok(Math.abs(step.corners.x3 / small.width - other.corners.x3 / large.width) <= tolerance);
      }
    });
  });
});

test('the watermark is a band and right-aligned text', () => {
  const plan = lowerManifest(withWatermark(), OUTPUT_SIZES['1080p']);
  const band = bands(plan).at(-1);
  const text = texts(plan).at(-1);
  assert.ok(band !== undefined && text !== undefined);
  assert.deepStrictEqual({ x: band.x, y: band.y, width: band.width, height: band.height }, { x: 1618, y: 1020, width: 273, height: 43 });
  assert.equal(band.firstFrame, null);
  assert.equal(text.anchor, 'right');
  assert.equal(text.anchorX, 1884);
  assert.equal(text.baselineY, 1051);
  assert.equal(text.fontSizePx, 24);
  assert.equal(text.opacity, 0.8);
  assert.deepStrictEqual(plan.textFiles.at(-1), { name: 'watermark.txt', text: 'Made with Briefrender' });
});
