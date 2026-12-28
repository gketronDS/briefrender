import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDeck } from '../../contracts/src/deck.ts';
import type { Deck } from '../../contracts/src/deck.ts';
import { checkManifestSpans } from '../../contracts/src/render-manifest.ts';
import type { RenderManifest } from '../../contracts/src/render-manifest.ts';
import { parseVideoPlan } from '../../contracts/src/video-plan.ts';
import type { Scene, VideoPlan } from '../../contracts/src/video-plan.ts';
import { readReferenceRun, REFERENCE_SCENARIOS } from '../../../apps/orchestrator/director/testing/reference-runs.ts';
import type { ReferenceScenario } from '../../../apps/orchestrator/director/testing/reference-runs.ts';
import { FIXTURE_DECK_NAMES } from '../../../apps/media-executor/src/testing/fixture-decks.ts';
import type { FixtureDeckName } from '../../../apps/media-executor/src/testing/fixture-decks.ts';
import { checkCompiledManifest, compileManifest, scenePicturePaths } from './compile-manifest.ts';
import type { CompileOptions, CompileResult, PictureSize } from './compile-manifest.ts';
import { loadCaptionFontMetrics } from './font-metrics.ts';
import type { PresenterChoice, PresenterFace } from './presenter-layout.ts';
import type { RenderIssue } from './render-issues.ts';
import { recordedTimeline } from './testing/camera-cases.ts';
import { planWithScene, withSlidePictures } from './testing/job-inputs.ts';

const metrics = await loadCaptionFontMetrics();
const DEFAULT_OPTIONS: CompileOptions = { burnedCaptions: true, watermarkText: null };

interface JobInputs {
  deck: Deck;
  plan: VideoPlan;
  pictureSizes: Map<string, PictureSize>;
}

async function recordedInputs(name: FixtureDeckName, scenario: ReferenceScenario): Promise<JobInputs> {
  const run = await readReferenceRun(name, scenario);
  const { deck, pictureSizes } = withSlidePictures(parseDeck(run.annotated_deck));
  return { deck, plan: parseVideoPlan(run.video_plan), pictureSizes };
}

function compile(inputs: JobInputs, options: CompileOptions = DEFAULT_OPTIONS): CompileResult {
  return compileManifest({ ...inputs, metrics, options });
}

function readyManifest(result: CompileResult): RenderManifest {
  assert.equal(result.status, 'ready', JSON.stringify(result));
  assert.ok(result.status === 'ready');
  return result.manifest;
}

function refusedIssues(result: CompileResult): RenderIssue[] {
  assert.ok(result.status === 'refused', 'expected a refusal');
  return result.issues;
}

function onlyIssue(result: CompileResult): RenderIssue {
  const found = refusedIssues(result);
  assert.equal(found.length, 1, JSON.stringify(found));
  return found[0] as RenderIssue;
}

// A plan of `count` scenes of `duration` seconds, each a copy of the charts plan's first scene.
function planOfScenes(plan: VideoPlan, count: number, duration: number, change: Partial<Scene> = {}): VideoPlan {
  const first = plan.scenes[0];
  assert.ok(first !== undefined);
  const scenes = Array.from({ length: count }, (_, index) => ({
    ...structuredClone(first),
    id: `scn_${index + 1}`,
    duration,
    focus_order: [],
    narration: { ...first.narration, text: '' },
    ...change,
  }));
  return { ...structuredClone(plan), scenes };
}

const charts = await recordedInputs('charts', 'standard');

test('compiles the charts plan into back-to-back scenes', () => {
  const manifest = readyManifest(compile(charts));
  assert.deepStrictEqual(manifest.scenes.map((scene) => scene.frame_count), [415, 623, 1038]);
  assert.deepStrictEqual(manifest.scenes.map((scene) => scene.first_frame), [0, 415, 1038]);
  assert.equal(manifest.total_frames, 2076);
  assert.deepStrictEqual(manifest.scenes.map((scene) => scene.camera.segments.length), [4, 6, 10]);
  for (const scene of manifest.scenes) {
    assert.equal(scene.timing_source, 'plan_estimate');
    assert.deepStrictEqual(scene.picture_rect, { x: 0, y: 0, w: 1, h: 1 });
  }
});

test('the charts scenes segments are the recorded reference timelines', async () => {
  const manifest = readyManifest(compile(charts));
  for (const scene of manifest.scenes) {
    assert.deepStrictEqual(scene.camera.segments, await recordedTimeline(`charts fixture ${scene.id}`));
  }
});

test('every recorded plan compiles and every span is filled exactly', async (t) => {
  for (const name of FIXTURE_DECK_NAMES) {
    for (const scenario of REFERENCE_SCENARIOS) {
      await t.test(`${name} ${scenario}`, async () => {
        const manifest = readyManifest(compile(await recordedInputs(name, scenario)));
        checkManifestSpans(manifest);
        for (const scene of manifest.scenes) {
          const cues = manifest.captions.cues.filter((cue) => cue.scene_id === scene.id);
          if (cues.length === 0) {
            continue;
          }
          assert.equal(cues[0]?.start_frame, scene.first_frame);
          assert.equal(cues.at(-1)?.end_frame, scene.first_frame + scene.frame_count);
          cues.slice(1).forEach((cue, index) => assert.equal(cue.start_frame, cues[index]?.end_frame));
        }
      });
    }
  }
});

test('compiling changes neither the plan nor the deck', () => {
  const before = structuredClone(charts);
  compile(charts);
  assert.deepStrictEqual(charts, before);
});

test('a 4:3 slide is fitted and its boxes are mapped before the viewport', () => {
  const pictureSizes = new Map(charts.pictureSizes);
  pictureSizes.set('assets/unit_1.png', { width: 1920, height: 1440 });
  const move = { kind: 'zoom_in', element_id: null, bbox: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }, start: 0, duration: 1 };
  const plan = planWithScene(charts.plan, 0, { focus_order: [move], duration: 2 });
  const manifest = readyManifest(compile({ ...charts, plan, pictureSizes }));
  const scene = manifest.scenes[0];
  assert.ok(scene !== undefined);
  assert.deepStrictEqual(scene.picture_rect, { x: 0.125, y: 0, w: 0.75, h: 1 });
  const target = scene.camera.segments[0]?.to;
  assert.ok(target !== undefined);
  assert.ok(Math.abs(target.zoom - 5) < 1e-12);
  assert.ok(Math.abs(target.x - 0.475) < 1e-12);
  assert.ok(Math.abs(target.y - 0.5) < 1e-12);
});

test('the picture of a notebook cell stays above the captions', () => {
  const deck = structuredClone(charts.deck);
  deck.units = deck.units.map((unit, index) => (index === 0 ? { ...unit, kind: 'cell' } : unit));
  const manifest = readyManifest(compile({ ...charts, deck }));
  const [cell, slide] = manifest.scenes;
  assert.ok(cell !== undefined && slide !== undefined);
  assert.ok(cell.picture_rect.y + cell.picture_rect.h <= 0.8);
  assert.deepStrictEqual(slide.picture_rect, { x: 0, y: 0, w: 1, h: 1 });
});

test('a scene with no usable duration is refused', () => {
  for (const duration of [0, -1]) {
    const issue = onlyIssue(compile({ ...charts, plan: planWithScene(charts.plan, 0, { duration }) }));
    assert.deepStrictEqual(issue, {
      code: 'scene_duration_invalid',
      sceneId: 'scn_01',
      message: `Scene scn_01 has no usable duration (${duration}); run the plan step again.`,
    });
  }
});

function deckWithUnit1Background(path: string | null): Deck {
  const deck = structuredClone(charts.deck);
  const unit = deck.units[0];
  assert.ok(unit !== undefined && unit.background !== null);
  unit.background = path === null ? null : { ...unit.background, path };
  return deck;
}

test('a slide with no picture is missing_slide_picture', () => {
  const issue = onlyIssue(compile({ ...charts, deck: deckWithUnit1Background(null) }));
  assert.deepStrictEqual(issue, {
    code: 'missing_slide_picture',
    sceneId: 'scn_01',
    message: 'Scene scn_01 needs the picture of slide unit_1, but deck.json has none; run decompose again without --skip-slide-images, with LibreOffice installed.',
  });
});

test('unsafe picture paths are refused', () => {
  for (const path of ['../secret.png', '/etc/passwd', 'assets\\x.png', 'assets/./x.png', 'C:x.png']) {
    const deck = deckWithUnit1Background(path);
    const issue = onlyIssue(compile({ ...charts, deck }));
    assert.deepStrictEqual(issue, {
      code: 'unsafe_picture_path',
      sceneId: 'scn_01',
      message: `The picture of slide unit_1 (${JSON.stringify(path)}) is not a path inside the job folder; refusing to read it.`,
    });
    assert.ok(!scenePicturePaths(deck, charts.plan).includes(path));
  }
});

test('a picture that could not be measured is picture_unreadable', () => {
  const pictureSizes = new Map(charts.pictureSizes);
  pictureSizes.delete('assets/unit_1.png');
  const issue = onlyIssue(compile({ ...charts, pictureSizes }));
  assert.deepStrictEqual(issue, {
    code: 'picture_unreadable',
    sceneId: 'scn_01',
    message: 'The picture of slide unit_1 (assets/unit_1.png) is missing or is not a PNG file; run decompose again.',
  });
});

test('a picture whose header says 0 wide or 0 high is picture_unreadable', () => {
  for (const size of [{ width: 0, height: 1080 }, { width: 1920, height: 0 }, { width: 0, height: 0 }]) {
    const pictureSizes = new Map(charts.pictureSizes);
    pictureSizes.set('assets/unit_1.png', size);
    const issue = onlyIssue(compile({ ...charts, pictureSizes }));
    assert.deepStrictEqual(issue, {
      code: 'picture_unreadable',
      sceneId: 'scn_01',
      message: 'The picture of slide unit_1 (assets/unit_1.png) is missing or is not a PNG file; run decompose again.',
    });
  }
});

test('the self-check refuses a manifest the contract refuses', () => {
  const manifest = readyManifest(compile(charts));
  checkCompiledManifest(manifest);
  for (const badNumber of [Number.NaN, Number.POSITIVE_INFINITY]) {
    const broken = structuredClone(manifest);
    const scene = broken.scenes[0];
    assert.ok(scene !== undefined);
    scene.picture_rect.y = badNumber;
    assert.throws(() => checkCompiledManifest(broken), /picture_rect/);
  }
  const zeroWide = structuredClone(manifest);
  const firstScene = zeroWide.scenes[0];
  assert.ok(firstScene !== undefined);
  firstScene.picture!.width_px = 0;
  assert.throws(() => checkCompiledManifest(zeroWide), /width_px/);
});

test('a slide picture whose sha256 is not 64 hex digits is picture_unreadable', () => {
  const deck = structuredClone(charts.deck);
  const unit = deck.units[0];
  assert.ok(unit !== undefined && unit.background !== null);
  unit.background = { ...unit.background, sha256: 'xyz' };
  assert.deepStrictEqual(onlyIssue(compile({ ...charts, deck })), {
    code: 'picture_unreadable',
    sceneId: 'scn_01',
    message: 'The picture of slide unit_1 (assets/unit_1.png) is missing or is not a PNG file; run decompose again.',
  });
});

test('a scene showing a unit not in the deck is unknown_unit', () => {
  const issue = onlyIssue(compile({ ...charts, plan: planWithScene(charts.plan, 0, { source_unit_id: 'unit_404' }) }));
  assert.deepStrictEqual(issue, {
    code: 'unknown_unit',
    sceneId: 'scn_01',
    message: 'Scene scn_01 shows unit_404, which is not in deck.json; run the plan step again on this folder.',
  });
});

test('two scenes with the same id are duplicate_scene_id, named once', () => {
  const twice = planWithScene(charts.plan, 1, { id: 'scn_01' });
  const thrice = planWithScene(twice, 2, { id: 'scn_01' });
  for (const plan of [twice, thrice]) {
    assert.deepStrictEqual(onlyIssue(compile({ ...charts, plan })), {
      code: 'duplicate_scene_id',
      sceneId: 'scn_01',
      message: 'Scene "scn_01" appears more than once in plan.json; run the plan step again.',
    });
  }
});

test('a duplicate scene id with a line break is printed on one line', () => {
  const plan = planWithScene(planWithScene(charts.plan, 0, { id: 'a\nb' }), 1, { id: 'a\nb' });
  const issue = onlyIssue(compile({ ...charts, plan }));
  assert.equal(issue.message, 'Scene "a\\nb" appears more than once in plan.json; run the plan step again.');
});

test('a plan made from another deck is deck_mismatch', () => {
  const plan = { ...structuredClone(charts.plan), deck_id: 'deck_other' };
  const issue = onlyIssue(compile({ ...charts, plan }));
  assert.equal(issue.code, 'deck_mismatch');
  assert.equal(issue.message, `plan.json was made from deck deck_other, but deck.json is deck ${charts.deck.id}; run the plan step again on this folder.`);
});

function withNarration(text: string): VideoPlan {
  const scene = charts.plan.scenes[0];
  assert.ok(scene !== undefined);
  return planWithScene(charts.plan, 0, { narration: { ...scene.narration, text } });
}

test('narration the font cannot draw is refused when captions are burned in', () => {
  const issue = onlyIssue(compile({ ...charts, plan: withNarration('Up 😀 中') }));
  assert.equal(issue.code, 'uncovered_characters');
  assert.equal(issue.sceneId, 'scn_01');
  assert.ok(issue.message.endsWith('cannot draw: U+1F600 😀, U+4E2D 中; edit the narration, or render with --no-burned-captions.'), issue.message);
});

test('narration with 100,000 characters the font lacks is refused quickly in a short sentence', () => {
  const characters = Array.from({ length: 100_000 }, (_, index) => String.fromCodePoint(0x20000 + index));
  const startedAt = performance.now();
  const issue = onlyIssue(compile({ ...charts, plan: withNarration(characters.join('')) }));
  const elapsedMs = performance.now() - startedAt;
  assert.equal(issue.code, 'uncovered_characters');
  assert.ok(issue.message.endsWith('U+20009 \u{20009} and 99990 more; edit the narration, or render with --no-burned-captions.'), issue.message.slice(0, 500));
  assert.ok(issue.message.length < 400, `${issue.message.length} characters`);
  // A generous bound so a slow, shared machine does not fail it.
  assert.ok(elapsedMs < 2000, `took ${elapsedMs} ms`);
});

test('narration the font cannot draw is accepted when captions are sidecar files only', () => {
  const manifest = readyManifest(compile({ ...charts, plan: withNarration('Up 😀 中') }, { burnedCaptions: false, watermarkText: null }));
  assert.equal(manifest.captions.cues[0]?.lines[0]?.text, 'Up 😀 中');
});

test('a word longer than a caption line is split, not refused', () => {
  const manifest = readyManifest(compile({ ...charts, plan: withNarration('x'.repeat(43)) }));
  assert.deepStrictEqual(manifest.captions.cues[0]?.lines.map((line) => line.text), ['x'.repeat(42), 'x']);
});

test('a watermark the font cannot draw is refused', () => {
  const issue = onlyIssue(compile(charts, { burnedCaptions: false, watermarkText: 'Made with 😀' }));
  assert.deepStrictEqual(issue, {
    code: 'uncovered_characters',
    sceneId: null,
    message: 'The watermark uses characters the caption font (Inter) cannot draw: U+1F600 😀; choose other text.',
  });
});

test('a watermark too wide for the corner is refused', () => {
  const issue = onlyIssue(compile(charts, { burnedCaptions: true, watermarkText: 'W'.repeat(30) }));
  assert.equal(issue.code, 'watermark_too_long');
  assert.equal(issue.message, 'The watermark text is too wide for the corner; use at most about 40 characters.');
});

test('61 scenes is too_many_scenes and nothing else', () => {
  const plan = planOfScenes(charts.plan, 61, 1, { source_unit_id: 'unit_404' });
  assert.deepStrictEqual(onlyIssue(compile({ ...charts, plan })), {
    code: 'too_many_scenes',
    sceneId: null,
    message: 'The plan has 61 scenes; at most 60 can be rendered in one video. Split the deck into smaller decks.',
  });
});

test('exactly 60 scenes is accepted', () => {
  const plan = planOfScenes(charts.plan, 60, 1, { source_unit_id: 'unit_1' });
  assert.equal(readyManifest(compile({ ...charts, plan })).scenes.length, 60);
});

test('exactly 600 seconds is accepted', () => {
  const plan = planOfScenes(charts.plan, 20, 30, { source_unit_id: 'unit_1' });
  assert.equal(readyManifest(compile({ ...charts, plan })).total_frames, 18_000);
});

test('14 scenes of 45 seconds is too_long', () => {
  const plan = planOfScenes(charts.plan, 14, 45, { source_unit_id: 'unit_1' });
  const issue = onlyIssue(compile({ ...charts, plan }));
  assert.equal(issue.code, 'too_long');
  assert.equal(issue.message, 'The video would be longer than 600 seconds; at most 600 seconds can be rendered in one video. Split the deck into smaller decks.');
});

test('more than 1000 camera segments is too_complex', () => {
  const boxA = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
  const boxB = { x: 0.6, y: 0.6, w: 0.2, h: 0.2 };
  const pans = Array.from({ length: 60 }, (_, index) => ({
    kind: 'pan',
    element_id: null,
    bbox: index % 2 === 0 ? boxA : boxB,
    start: index * 0.5,
    duration: 0.5,
  }));
  const plan = planOfScenes(charts.plan, 20, 30, { source_unit_id: 'unit_1', focus_order: pans });
  assert.deepStrictEqual(onlyIssue(compile({ ...charts, plan })), {
    code: 'too_complex',
    sceneId: null,
    message: 'The plan has 1200 camera segments in all; at most 1000 can be rendered in one video. Shorten the plan.',
  });
});

test('several problems are all reported, in scene order', () => {
  const withBadDuration = planWithScene(charts.plan, 0, { duration: 0 });
  const plan = planWithScene(withBadDuration, 2, { source_unit_id: 'unit_404' });
  const found = refusedIssues(compile({ ...charts, plan }));
  assert.deepStrictEqual(found.map((issue) => [issue.code, issue.sceneId]), [
    ['scene_duration_invalid', 'scn_01'],
    ['unknown_unit', 'scn_03'],
  ]);
});

test('options are recorded', () => {
  const manifest = readyManifest(compile(charts, { burnedCaptions: false, watermarkText: '  Made  with Briefrender ' }));
  assert.equal(manifest.captions.burned_in, false);
  assert.equal(manifest.watermark?.text, 'Made with Briefrender');
  assert.equal(manifest.watermark?.width_em, 10.79248046875);
});

test('a scene shows its speaker only while its audio is the sound recorded with the camera', () => {
  const clip = (name: string, sha: string) => ({ path: `voice/${name}.wav`, sha256: sha.repeat(64), durationMs: 2000 });
  const clips = new Map([['scn_01', clip('scn_01', 'a')], ['scn_02', clip('scn_02', 'b')]]);
  const face = (sceneId: string, audioSha: string): PresenterFace => ({
    path: `voice/takes/${sceneId}/take-1.mp4`,
    sha256: 'e'.repeat(64),
    durationMs: 2000,
    widthPx: 1280,
    heightPx: 720,
    audioSha256: audioSha.repeat(64),
  });
  // scn_02 now has other audio than its face, and scn_03 has none.
  const faces = new Map([['scn_01', face('scn_01', 'a')], ['scn_02', face('scn_02', 'c')], ['scn_03', face('scn_03', 'd')]]);
  const presenter: PresenterChoice = { corner: 'top_left', size: 'large', faces };
  const input = { ...charts, metrics, options: DEFAULT_OPTIONS };

  const result = compileManifest({ ...input, clips, presenter });
  assert.ok(result.status === 'ready', JSON.stringify(result));
  assert.deepStrictEqual(result.manifest.scenes.map((scene) => scene.presenter?.path), ['voice/takes/scn_01/take-1.mp4', undefined, undefined]);
  assert.deepStrictEqual(result.manifest.scenes[0]?.presenter?.rect, { x: 0.05, y: 0.05, w: 0.21375, h: 0.38 });
  assert.deepStrictEqual(result.facelessSceneIds, ['scn_02', 'scn_03']);

  // Without the voice no face is shown; without a presenter nothing is said, and no key is added.
  const silent = compileManifest({ ...input, presenter });
  assert.ok(silent.status === 'ready');
  assert.deepStrictEqual(silent.facelessSceneIds, ['scn_01', 'scn_02', 'scn_03']);
  const faceless = compileManifest({ ...input, clips });
  assert.ok(faceless.status === 'ready');
  assert.deepStrictEqual(faceless.facelessSceneIds, []);
  assert.ok(faceless.manifest.scenes.every((scene) => !('presenter' in scene)));
});

test('the camera rests on the whole frame for the whole picture of a notebook cell, so it stays above the captions', () => {
  const deck = structuredClone(charts.deck);
  deck.units = deck.units.map((unit) => ({ ...unit, kind: 'cell' }));
  const whole = { x: 0, y: 0, w: 1, h: 1 };
  const moves = ['hold', 'zoom'].map((kind, index) => ({ kind, element_id: null, bbox: whole, start: index, duration: 1 }));
  const plan = planOfScenes(charts.plan, 1, 4, { source_unit_id: 'unit_1', focus_order: moves });
  const [scene] = readyManifest(compile({ ...charts, deck, plan })).scenes;
  assert.ok(scene !== undefined && scene.camera.segments.length > 0);
  assert.deepStrictEqual(scene.camera.segments.flatMap((segment) => [segment.from.zoom, segment.to.zoom]).filter((zoom) => zoom !== 1), []);
});
