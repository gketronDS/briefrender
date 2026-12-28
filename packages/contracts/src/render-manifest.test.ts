import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkManifestSpans, largestCaptionBandTop, parseRenderManifest } from './render-manifest.ts';
import type { PlacedPicture, RenderManifest, SlideDrawing } from './render-manifest.ts';
import { drawnRenderManifest } from './testing/sample-drawing.ts';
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

// The sample manifest with a spoken first scene (1.8 s of audio in its 2 s) and a silent second one.
function manifestWithAudio(): RenderManifest {
  const manifest = sampleRenderManifest();
  sceneAt(manifest, 0).audio = { path: 'voice/scn_01.wav', sha256: 'c'.repeat(64), duration_ms: 1800 };
  manifest.audio_track = { codec: 'aac', sample_rate_hz: 48_000, channels: 1, bitrate_kbps: 192, tail_frames: 6 };
  return manifest;
}

test('a manifest with scene audio and an audio track parses and writes back unchanged', () => {
  const manifest = manifestWithAudio();
  assert.deepStrictEqual(parseRenderManifest(JSON.parse(JSON.stringify(manifest))), manifest);
});

test('scene audio longer than 120 seconds, or of no usable length, is refused', () => {
  for (const durationMs of [120_001, 0, Number.NaN, Infinity]) {
    const manifest = manifestWithAudio();
    Object.assign(sceneAt(manifest, 0).audio ?? {}, { duration_ms: durationMs });
    assert.throws(() => parseRenderManifest(manifest), String(durationMs));
  }
});

test('checkManifestSpans refuses audio longer than its scene', () => {
  const manifest = manifestWithAudio();
  Object.assign(sceneAt(manifest, 0).audio ?? {}, { duration_ms: 2001 });
  assert.throws(() => checkManifestSpans(manifest), /^Error: manifest: scene scn_01's audio lasts longer than its 60 frames$/);
});

test('checkManifestSpans refuses scene audio without a track, and a track without scene audio', () => {
  const withoutTrack = manifestWithAudio();
  delete withoutTrack.audio_track;
  assert.throws(() => checkManifestSpans(withoutTrack), /^Error: manifest: a scene has audio but there is no audio_track$/);
  const withoutAudio = manifestWithAudio();
  delete sceneAt(withoutAudio, 0).audio;
  assert.throws(() => checkManifestSpans(withoutAudio), /^Error: manifest: there is an audio_track but no scene has audio$/);
});

test('a scene has a picture or a drawing: exactly one', () => {
  assert.doesNotThrow(() => parseRenderManifest(drawnRenderManifest()));

  const both = drawnRenderManifest();
  Object.assign(both.scenes[0]!, { picture: sampleRenderManifest().scenes[0]!.picture });
  assert.throws(() => parseRenderManifest(both), /scene scn_01 must have a picture or a drawing, and not both/);

  const neither = drawnRenderManifest();
  delete neither.scenes[0]!.drawing;
  assert.throws(() => parseRenderManifest(neither), /scene scn_01 must have a picture or a drawing, and not both/);
});

function placedPicture(change: object = {}): PlacedPicture {
  return { picture: { path: 'assets/page.png', sha256: 'a'.repeat(64), width_px: 30, height_px: 20, ...change }, rect: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 } };
}

test('a drawing may hold pictures, and one without them is written as before', () => {
  const manifest = drawnRenderManifest();
  assert.ok(!('pictures' in parseRenderManifest(manifest).scenes[0]!.drawing!));
  manifest.scenes[0]!.drawing!.pictures = [placedPicture()];
  assert.deepEqual(parseRenderManifest(manifest), manifest);
});

test('a drawing holds only colours, one-line texts, plain font names and places inside the frame', () => {
  const changes: ((drawing: SlideDrawing) => void)[] = [
    (drawing) => (drawing.background_color = 'red,scale=1'),
    (drawing) => (drawing.rectangles[0]!.color = '#fff'),
    (drawing) => (drawing.rectangles[0]!.x = 1.5),
    (drawing) => (drawing.texts[0]!.baseline_y = Number.NaN),
    (drawing) => (drawing.texts[0]!.text = 'a\nb'),
    (drawing) => (drawing.texts[0]!.text = 'a\n'),
    (drawing) => (drawing.texts[0]!.text = ''),
    (drawing) => (drawing.texts[0]!.font_file = '../font.ttf'),
    (drawing) => (drawing.texts[0]!.font_file = 'NotListed.ttf'),
    (drawing) => (drawing.texts = Array(121).fill(drawing.texts[0])),
    (drawing) => (drawing.rectangles = Array(61).fill(drawing.rectangles[0])),
    (drawing) => (drawing.pictures = Array(5).fill(placedPicture())),
    (drawing) => (drawing.pictures = [placedPicture({ sha256: 'x' })]),
  ];
  for (const change of changes) {
    const manifest = drawnRenderManifest();
    change(manifest.scenes[0]!.drawing!);
    assert.throws(() => parseRenderManifest(manifest), String(change));
  }
});

// The spoken sample whose first scene also shows its speaker, bottom right, from a 1280 x 720 camera.
function manifestWithPresenter(): RenderManifest {
  const manifest = manifestWithAudio();
  sceneAt(manifest, 0).presenter = {
    path: 'voice/takes/scn_01/take-1.mp4',
    sha256: 'd'.repeat(64),
    duration_ms: 1800,
    width_px: 1280,
    height_px: 720,
    crop: { x: 0.21875, y: 0, w: 0.5625, h: 1 },
    rect: { x: 0.78125, y: 0.4, w: 0.16875, h: 0.3 },
  };
  return manifest;
}

function presenterOf(manifest: RenderManifest) {
  const presenter = sceneAt(manifest, 0).presenter;
  assert.ok(presenter !== undefined);
  return presenter;
}

test('a manifest with a presenter parses and writes back unchanged', () => {
  const manifest = manifestWithPresenter();
  assert.deepStrictEqual(parseRenderManifest(JSON.parse(JSON.stringify(manifest))), manifest);
});

test('a presenter of an impossible size, length or place is refused by the schema', () => {
  const changes = [{ width_px: 1e9 }, { width_px: 1282 }, { width_px: 641 }, { height_px: 0 }, { height_px: 722 }, { duration_ms: 0 }, { duration_ms: 120_035 }, { sha256: 'x' }, { rect: { x: -0.1, y: 0, w: 0.1, h: 0.1 } }];
  for (const change of changes) {
    const manifest = manifestWithPresenter();
    Object.assign(presenterOf(manifest), change);
    assert.throws(() => parseRenderManifest(manifest), JSON.stringify(change));
  }
});

test('checkManifestSpans refuses a presenter that cannot be shown as the manifest says', () => {
  const cases: [change: (manifest: RenderManifest) => void, message: RegExp][] = [
    [(manifest) => { delete sceneAt(manifest, 0).audio; delete manifest.audio_track; }, /presenter but no audio/],
    [(manifest) => { presenterOf(manifest).rect.x = 0.9; }, /outside its picture or the frame/],
    [(manifest) => { presenterOf(manifest).crop.x = 0.5; }, /outside its picture or the frame/],
    [(manifest) => { presenterOf(manifest).rect.w = 0; }, /is empty/],
    [(manifest) => { presenterOf(manifest).crop = { x: 0, y: 0, w: 1, h: 1 }; }, /would be squashed/],
    // The largest band starts at 0.8033.
    [(manifest) => { presenterOf(manifest).rect.y = 0.504; }, /reaches into the caption band/],
  ];
  for (const [change, message] of cases) {
    const manifest = manifestWithPresenter();
    change(manifest);
    assert.throws(() => checkManifestSpans(manifest), message);
  }
});

test('the largest caption band starts where two lines do', () => {
  const manifest = sampleRenderManifest();
  // 1 - 0.05 - (2 * 1.3 + 2 * 0.35) * 2 / 45
  assert.ok(Math.abs(largestCaptionBandTop(manifest.captions.style) - 0.8033333) < 1e-6);
  // The face stays clear of the band also when the captions are not drawn.
  const undrawn = manifestWithPresenter();
  undrawn.captions.burned_in = false;
  presenterOf(undrawn).rect.y = 0.504;
  assert.throws(() => checkManifestSpans(undrawn), /reaches into the caption band/);
});
