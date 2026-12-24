import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDeck } from '../../contracts/src/deck.ts';
import type { RenderManifest } from '../../contracts/src/render-manifest.ts';
import { parseVideoPlan } from '../../contracts/src/video-plan.ts';
import type { VideoPlan } from '../../contracts/src/video-plan.ts';
import { readReferenceRun } from '../../../apps/orchestrator/director/testing/reference-runs.ts';
import { compileManifest } from './compile-manifest.ts';
import type { CompileResult } from './compile-manifest.ts';
import { loadCaptionFontMetrics } from './font-metrics.ts';
import { framesForAudio } from './scene-timing.ts';
import type { SceneClip } from './scene-timing.ts';
import { planWithScene, withSlidePictures } from './testing/job-inputs.ts';

const metrics = await loadCaptionFontMetrics();
const run = await readReferenceRun('charts', 'standard');
const { deck, pictureSizes } = withSlidePictures(parseDeck(run.annotated_deck));
const plan = parseVideoPlan(run.video_plan);
const firstSceneId = sceneIdAt(plan, 0);

function sceneIdAt(from: VideoPlan, index: number): string {
  const scene = from.scenes[index];
  assert.ok(scene !== undefined);
  return scene.id;
}

function clip(durationMs: number): SceneClip {
  return { path: 'voice/clip.wav', sha256: 'c'.repeat(64), durationMs };
}

function compile(clips: Map<string, SceneClip> | undefined, usedPlan = plan): CompileResult {
  return compileManifest({ deck, plan: usedPlan, pictureSizes, metrics, options: { burnedCaptions: true, watermarkText: null }, clips });
}

function ready(result: CompileResult): RenderManifest {
  assert.ok(result.status === 'ready', JSON.stringify(result));
  return result.manifest;
}

function issueCodes(result: CompileResult): string[] {
  assert.ok(result.status === 'refused', 'expected a refusal');
  return result.issues.map((issue) => issue.code);
}

test('audio is rounded up to whole frames, plus the 6-frame tail', () => {
  assert.equal(framesForAudio(1000), 30 + 6);
  assert.equal(framesForAudio(1001), 31 + 6);
  assert.equal(framesForAudio(1033), 31 + 6);
  assert.equal(framesForAudio(1034), 32 + 6);
  assert.equal(framesForAudio(1), 1 + 6);
});

test('a scene with audio lasts as long as its audio, and later scenes move with it', () => {
  const manifest = ready(compile(new Map([[firstSceneId, clip(9001)]])));
  // 9.001 s is 270.03 frames: 271, plus 6.
  assert.deepStrictEqual(manifest.scenes.map((scene) => scene.frame_count), [277, 623, 1038]);
  assert.deepStrictEqual(manifest.scenes.map((scene) => scene.first_frame), [0, 277, 900]);
  assert.deepStrictEqual(manifest.scenes.map((scene) => scene.timing_source), ['measured_audio', 'plan_estimate', 'plan_estimate']);
  assert.deepStrictEqual(manifest.scenes[0]?.audio, { path: 'voice/clip.wav', sha256: 'c'.repeat(64), duration_ms: 9001 });
  assert.ok(!('audio' in (manifest.scenes[1] ?? {})));
  assert.deepStrictEqual(manifest.audio_track, { codec: 'aac', sample_rate_hz: 48_000, channels: 1, bitrate_kbps: 192, tail_frames: 6 });
});

test('the camera moves are scaled by new length over planned length', () => {
  const planned = ready(compile(undefined)).scenes[0];
  const spoken = ready(compile(new Map([[firstSceneId, clip(27_600)]]))).scenes[0];
  assert.ok(planned !== undefined && spoken !== undefined);
  assert.equal(spoken.frame_count, 828 + 6);
  assert.equal(spoken.camera.segments.length, planned.camera.segments.length);
  const factor = spoken.frame_count / planned.frame_count;
  spoken.camera.segments.forEach((segment, index) => {
    const before = planned.camera.segments[index];
    assert.ok(before !== undefined);
    // Within a frame: each side was rounded to whole frames once.
    assert.ok(Math.abs(segment.scene_end_frame - before.scene_end_frame * factor) <= 1.5, `segment ${index}`);
    assert.deepStrictEqual(segment.to, before.to);
  });
  assert.equal(spoken.camera.segments.at(-1)?.scene_end_frame, spoken.frame_count);
});

test('the caption cues fill the new length', () => {
  const manifest = ready(compile(new Map([[firstSceneId, clip(27_500)]])));
  const cues = manifest.captions.cues.filter((cue) => cue.scene_id === firstSceneId);
  assert.equal(cues[0]?.start_frame, 0);
  assert.equal(cues.at(-1)?.end_frame, 825 + 6);
});

test('with no clips the manifest is the one compiled without any', () => {
  assert.deepStrictEqual(compile(new Map()), compile(undefined));
  assert.ok(!('audio_track' in ready(compile(new Map()))));
});

test('audio over 120 seconds is refused; exactly 120 seconds is not', () => {
  const tooLong = compile(new Map([[firstSceneId, clip(120_001)]]));
  assert.deepStrictEqual(issueCodes(tooLong), ['audio_too_long']);
  assert.ok(tooLong.status === 'refused');
  assert.equal(tooLong.issues[0]?.message, `The audio of scene ${JSON.stringify(firstSceneId)} lasts 120.001 seconds; one scene's audio can last at most 120 seconds. Shorten its narration.`);
  assert.equal(ready(compile(new Map([[firstSceneId, clip(120_000)]]))).scenes[0]?.frame_count, 3606);
});

test('the 600-second limit counts the audio lengths, not the estimates', () => {
  const template = plan.scenes[0];
  assert.ok(template !== undefined);
  const scenes = Array.from({ length: 6 }, (_, index) => ({ ...structuredClone(template), id: `scn_${index}`, duration: 1 }));
  const sixScenes = { ...structuredClone(plan), scenes };
  const clips = (durationMs: number) => new Map(scenes.map((scene) => [scene.id, clip(durationMs)]));
  assert.deepStrictEqual(issueCodes(compile(clips(110_000), sixScenes)), ['too_long']);
  assert.equal(ready(compile(clips(99_000), sixScenes)).total_frames, 6 * (2970 + 6));
});

// The reference rescales only when the planned length is above zero, and takes the audio's length either way.
test('a scene with audio needs no usable planned length', () => {
  const zeroLength = planWithScene(plan, 0, { duration: 0 });
  assert.deepStrictEqual(issueCodes(compile(undefined, zeroLength)), ['scene_duration_invalid']);
  assert.equal(ready(compile(new Map([[firstSceneId, clip(1000)]]), planWithScene(plan, 0, { duration: 0, narration: { text: 'Short.', evidence_refs: [], duration: null, audio: null } }))).scenes[0]?.frame_count, 36);
});

// A plan is a file anyone may have edited. Scaling such times gives Infinity, or NaN when an
// infinite start meets an infinite duration, and neither can become a frame number.
test('camera times that cannot be scaled to the audio are refused in one sentence', () => {
  const tinyLength = planWithScene(plan, 0, { duration: 1e-310 });
  const hugeMove = { kind: 'pan', element_id: null, bbox: null, start: -1.7e308, duration: 1.7e308 };
  const hugeTimes = planWithScene(plan, 0, { duration: 0.1, focus_order: [hugeMove] });
  for (const badPlan of [tinyLength, hugeTimes]) {
    const result = compile(new Map([[firstSceneId, clip(27_600)]]), badPlan);
    assert.deepStrictEqual(issueCodes(result), ['camera_times_invalid']);
    assert.ok(result.status === 'refused');
    assert.equal(
      result.issues[0]?.message,
      `Scene ${JSON.stringify(firstSceneId)} has a planned length or camera times that cannot be fitted to its audio; run the plan step again.`,
    );
  }
});
