import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkManifestSpans, parseRenderManifest } from './render-manifest.ts';
import type { RenderManifest } from './render-manifest.ts';
import { sampleRenderManifest } from './testing/sample-render-manifest.ts';

// Index helpers that fail loudly instead of returning undefined.
function sceneAt(manifest: RenderManifest, index: number) {
  const scene = manifest.scenes[index];
  assert.ok(scene !== undefined);
  return scene;
}
function cueAt(manifest: RenderManifest, index: number) {
  const cue = manifest.captions.cues[index];
  assert.ok(cue !== undefined);
  return cue;
}

const SPANS_ERROR = /^Error: manifest: /;

test('the sample manifest parses and writes back unchanged', () => {
  const manifest = sampleRenderManifest();
  const roundTripped = parseRenderManifest(JSON.parse(JSON.stringify(manifest)));
  assert.deepStrictEqual(roundTripped, manifest);
});

test('an unknown key is refused', () => {
  const atTopLevel = { ...sampleRenderManifest(), extra: 1 };
  assert.throws(() => parseRenderManifest(atTopLevel));
  const inScene = sampleRenderManifest();
  Object.assign(sceneAt(inScene, 0), { extra: 1 });
  assert.throws(() => parseRenderManifest(inScene));
});

test('a zoom above 10 or below 1 is refused', () => {
  for (const zoom of [10.5, 0.9]) {
    const manifest = sampleRenderManifest();
    const segment = sceneAt(manifest, 0).camera.segments[1];
    assert.ok(segment !== undefined);
    segment.to.zoom = zoom;
    assert.throws(() => parseRenderManifest(manifest));
  }
});

test('a cue with three lines is refused', () => {
  const manifest = sampleRenderManifest();
  cueAt(manifest, 1).lines.push({ text: 'third', width_em: 1 });
  assert.throws(() => parseRenderManifest(manifest));
});

test('fps 25 is refused', () => {
  const manifest = { ...sampleRenderManifest(), fps: 25 };
  assert.throws(() => parseRenderManifest(manifest));
});

test('checkManifestSpans refuses a gap between scenes', () => {
  const manifest = sampleRenderManifest();
  sceneAt(manifest, 1).first_frame = 61;
  assert.throws(() => checkManifestSpans(manifest), SPANS_ERROR);
});

test('checkManifestSpans refuses a wrong total_frames', () => {
  const manifest = sampleRenderManifest();
  manifest.total_frames = 91;
  assert.throws(() => checkManifestSpans(manifest), SPANS_ERROR);
});

test('checkManifestSpans refuses segments that do not reach the scene end', () => {
  const manifest = sampleRenderManifest();
  const lastSegment = sceneAt(manifest, 0).camera.segments[1];
  assert.ok(lastSegment !== undefined);
  lastSegment.scene_end_frame = 59;
  assert.throws(() => checkManifestSpans(manifest), SPANS_ERROR);
});

test('checkManifestSpans refuses a segment whose end equals its start', () => {
  const manifest = sampleRenderManifest();
  const scene = sceneAt(manifest, 0);
  const firstSegment = scene.camera.segments[0];
  assert.ok(firstSegment !== undefined);
  firstSegment.scene_end_frame = 0;
  assert.throws(() => checkManifestSpans(manifest), SPANS_ERROR);
});

test('checkManifestSpans refuses a cue past its scene', () => {
  const manifest = sampleRenderManifest();
  cueAt(manifest, 1).end_frame = 61;
  assert.throws(() => checkManifestSpans(manifest), SPANS_ERROR);
});

test('checkManifestSpans refuses overlapping cues', () => {
  const manifest = sampleRenderManifest();
  cueAt(manifest, 1).start_frame = 44;
  assert.throws(() => checkManifestSpans(manifest), SPANS_ERROR);
});

test('checkManifestSpans refuses a cue naming an unknown scene', () => {
  const manifest = sampleRenderManifest();
  cueAt(manifest, 1).scene_id = 'scn_09';
  assert.throws(() => checkManifestSpans(manifest), SPANS_ERROR);
});

test('checkManifestSpans refuses duplicate scene ids', () => {
  const manifest = sampleRenderManifest();
  sceneAt(manifest, 1).id = 'scn_01';
  // The exact message: a cue pointing at the second scn_01 would also throw, for another reason.
  assert.throws(() => checkManifestSpans(manifest), /^Error: manifest: scene id scn_01 is used twice$/);
});
