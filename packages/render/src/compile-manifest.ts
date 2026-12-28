// The compiler: deck.json + plan.json -> the render manifest. Pure: it reads nothing from disk
// (the command measures the pictures and passes their sizes in) and changes neither input.
// Every time is turned into whole frames here, once (D5); nothing downstream rounds again.
import type { BBox, Deck, SourceUnit } from '../../contracts/src/deck.ts';
import { MAX_SCENE_AUDIO_MS, parseRenderManifest, RENDER_MANIFEST_FORMAT } from '../../contracts/src/render-manifest.ts';
import type { CameraSegment, Cue, Rect, RenderManifest, ScenePicture, ScenePresenter, SlideDrawing, Watermark } from '../../contracts/src/render-manifest.ts';
import { isSafeRelativePath } from '../../contracts/src/safe-path.ts';
import type { Scene, VideoPlan } from '../../contracts/src/video-plan.ts';
import { boxAboveCaptions, cameraTimeline } from './camera.ts';
import type { TimedMove } from './camera.ts';
import { CAPTION_STYLE, cutSceneCues, normalizeCaptionText } from './captions.ts';
import type { SceneCue } from './captions.ts';
import { manifestFontPin, textWidthEm, uncoveredCharacters } from './font-metrics.ts';
import type { FontMetrics } from './font-metrics.ts';
import { fitPictureRect, slideBoxToFrame } from './picture-fit.ts';
import { scenePresenter } from './presenter-layout.ts';
import type { PresenterChoice } from './presenter-layout.ts';
import { CONTENT_BOTTOM, SLIDE_HEIGHT_PT } from './slide/layout.ts';
import * as issues from './render-issues.ts';
import type { RenderIssue } from './render-issues.ts';
import { drawingFonts, drawScene, isDrawnUnit, placedPicturePaths, usableBrand } from './scene-drawing.ts';
import type { UsableBrand } from './scene-drawing.ts';
import type { FontFace } from './slide/text-fit.ts';
import { AUDIO_TRACK, movesFitAudio, sceneTiming } from './scene-timing.ts';
import type { SceneClip, SceneTiming } from './scene-timing.ts';

// The reference's canvas colour (render_timeline.py:26), shown around a slide that is not 16:9.
const CANVAS_COLOR = '#1a1a2e';

export interface PictureSize {
  width: number;
  height: number;
}

export interface CompileOptions {
  burnedCaptions: boolean;
  watermarkText: string | null;
}

export interface CompileInput {
  deck: Deck;
  plan: VideoPlan;
  // Measured by the caller, by job-relative picture path. A path missing here could not be read.
  pictureSizes: ReadonlyMap<string, PictureSize>;
  metrics: FontMetrics;
  options: CompileOptions;
  // Measured and checked by the caller, by scene id. A scene with no clip is silent.
  clips?: ReadonlyMap<string, SceneClip>;
  // Left out when no scene shows its speaker.
  presenter?: PresenterChoice;
}

// `captionNotes`: one sentence for each scene whose captions could not follow the spoken words.
// `facelessSceneIds`: the scenes that have a face, which was recorded with other audio than theirs.
export type CompileResult = { status: 'ready'; manifest: RenderManifest; captionNotes: string[]; facelessSceneIds: string[] } | { status: 'refused'; issues: RenderIssue[] };

// What a scene shows, and where in the frame: a picture from the deck, or a drawing.
interface Visual {
  shown: { picture: ScenePicture } | { drawing: SlideDrawing };
  pictureRect: Rect;
  // The fonts of a drawing; empty for a picture.
  faces: Set<FontFace>;
}

// One scene with everything decided, before it gets its place in the whole video.
interface ResolvedScene extends Visual {
  scene: Scene;
  timing: SceneTiming;
  clip: SceneClip | undefined;
  segments: CameraSegment[];
  cues: SceneCue[];
  wordTimingProblem?: string;
}

function unitPicturePath(unit: SourceUnit | undefined): string | null {
  return unit?.background?.path ?? null;
}

function hasDrawnScene(deck: Deck, plan: VideoPlan, unitsById: ReadonlyMap<string, SourceUnit>): boolean {
  return plan.scenes.some((scene) => {
    const unit = unitsById.get(scene.source_unit_id);
    return unit !== undefined && isDrawnUnit(deck, unit);
  });
}

// The safe picture paths of the units the plan's scenes show, unique, in scene order:
// what the command must measure before compiling. The logo comes last, when a slide is drawn.
export function scenePicturePaths(deck: Deck, plan: VideoPlan): string[] {
  const unitsById = new Map(deck.units.map((unit) => [unit.id, unit]));
  const paths: string[] = [];
  for (const scene of plan.scenes) {
    const unit = unitsById.get(scene.source_unit_id);
    const slidePicture = unitPicturePath(unit);
    const placedPictures = unit === undefined ? [] : placedPicturePaths(deck, unit);
    for (const path of slidePicture === null ? placedPictures : [slidePicture]) {
      if (isSafeRelativePath(path) && !paths.includes(path)) {
        paths.push(path);
      }
    }
  }
  const logoPath = deck.brand?.logo?.path ?? null;
  if (hasDrawnScene(deck, plan, unitsById) && logoPath !== null && isSafeRelativePath(logoPath) && !paths.includes(logoPath)) {
    paths.push(logoPath);
  }
  return paths;
}

// A PNG header can say any 32-bit width and height, 0 included. A picture must be at least
// 1 x 1 pixel, or fitting it divides by zero (fitPictureRect) and the manifest holds NaN.
function isUsablePictureSize(size: PictureSize): boolean {
  const widthIsUsable = Number.isInteger(size.width) && size.width >= 1;
  const heightIsUsable = Number.isInteger(size.height) && size.height >= 1;
  return widthIsUsable && heightIsUsable;
}

// Stage 1a: no scene's audio is too long. Checked before the video's length, so one absurd
// clip is named rather than reported as a video that is too long.
function checkClipLengths(input: CompileInput): RenderIssue[] {
  const found: RenderIssue[] = [];
  for (const scene of input.plan.scenes) {
    const clip = input.clips?.get(scene.id);
    if (clip !== undefined && clip.durationMs > MAX_SCENE_AUDIO_MS) {
      found.push(issues.audioTooLong(scene.id, clip.durationMs));
    }
  }
  return found;
}

// Stage 1b: bounds on the plan, with the audio's lengths in place of the estimates. When any
// is broken, nothing else is reported.
function checkBounds(input: CompileInput): RenderIssue[] {
  const plan = input.plan;
  if (plan.scenes.length === 0) {
    return [issues.noScenes()];
  }
  const found: RenderIssue[] = [];
  if (plan.scenes.length > issues.MAX_SCENES) {
    found.push(issues.tooManyScenes(plan.scenes.length));
  }
  // A scene with no usable length counts as nothing here; stage 3 reports it.
  const totalFrames = plan.scenes.reduce((sum, scene) => sum + (sceneTiming(scene, input.clips?.get(scene.id))?.frameCount ?? 0), 0);
  if (totalFrames > issues.MAX_TOTAL_FRAMES) {
    found.push(issues.tooLong());
  }
  return found;
}

// Stage 2 (with the deck check): every scene id is used once. A repeated id is reported once, where it first repeats.
function checkSceneIds(plan: VideoPlan): RenderIssue[] {
  const seenIds = new Set<string>();
  const repeatedIds = new Set<string>();
  for (const scene of plan.scenes) {
    if (seenIds.has(scene.id)) {
      repeatedIds.add(scene.id);
    }
    seenIds.add(scene.id);
  }
  return [...repeatedIds].map((sceneId) => issues.duplicateSceneId(sceneId));
}

// A notebook's chart has its axis at the bottom edge, where the captions are drawn, so it is
// fitted above them. Slides and pages keep the whole frame.
function pictureHeightShare(unit: SourceUnit): number {
  return unit.kind === 'cell' ? CONTENT_BOTTOM / SLIDE_HEIGHT_PT : 1;
}

// Stage 3a: the scene's picture, from its deck unit's background (D6: no stand-in).
function resolvePicture(scene: Scene, unit: SourceUnit, input: CompileInput, found: RenderIssue[]): Visual | null {
  const background = unit.background;
  const path = background?.path ?? null;
  if (background === null || path === null) {
    found.push(issues.missingSlidePicture(scene.id, unit.id));
    return null;
  }
  if (!isSafeRelativePath(path)) {
    found.push(issues.unsafePicturePath(scene.id, unit.id, path));
    return null;
  }
  const size = input.pictureSizes.get(path);
  // A sha256 that is not 64 hex digits did not come from step 1; it is treated like a picture
  // that cannot be read, since the manifest pins pictures by it.
  const hasValidSha = /^[0-9a-f]{64}$/.test(background.sha256);
  if (size === undefined || !isUsablePictureSize(size) || !hasValidSha) {
    found.push(issues.pictureUnreadable(scene.id, unit.id, path));
    return null;
  }
  const picture = { path, sha256: background.sha256, width_px: size.width, height_px: size.height };
  return { shown: { picture }, pictureRect: fitPictureRect(size.width, size.height, pictureHeightShare(unit)), faces: new Set() };
}

const WHOLE_FRAME: Rect = { x: 0, y: 0, w: 1, h: 1 };

// Stage 3a for a unit without a picture. `usable` is null when the brand itself was refused.
function resolveDrawing(scene: Scene, unit: SourceUnit, input: CompileInput, usable: UsableBrand | null, found: RenderIssue[]): Visual | null {
  const drawn = usable === null ? null : drawScene(scene, unit, input.deck, usable, input.pictureSizes, found);
  return drawn === null ? null : { shown: { drawing: drawn.drawing }, pictureRect: { ...WHOLE_FRAME }, faces: drawn.faces };
}

// The brand, checked once, when at least one scene is drawn with it.
function resolveBrand(input: CompileInput, unitsById: ReadonlyMap<string, SourceUnit>, found: RenderIssue[]): UsableBrand | null {
  const brand = input.deck.brand;
  if (brand === undefined || !hasDrawnScene(input.deck, input.plan, unitsById)) {
    return null;
  }
  return usableBrand(brand, input.pictureSizes, found);
}

// The plan's boxes are fractions of the slide; the camera works in fractions of the frame,
// so each box is mapped through the picture's place in the frame first (D7).
//
// The whole picture of a notebook's cell stands for the whole frame. Its place in the frame would
// make the camera zoom until the picture fills the height, and end up under the captions again.
function sceneSegments(scene: Scene, visual: Visual, isCell: boolean, timing: SceneTiming): CameraSegment[] {
  // Only these slides have boxes that the camera moves close to. The others stay as they were.
  const hasPlacedPicture = 'drawing' in visual.shown && visual.shown.drawing.pictures !== undefined;
  const boxInFrame = (box: BBox): Rect => {
    if (isCell && coversPicture(box)) {
      return { ...WHOLE_FRAME };
    }
    const inFrame = slideBoxToFrame(box, visual.pictureRect);
    return hasPlacedPicture ? boxAboveCaptions(inFrame) : inFrame;
  };
  const moves: TimedMove[] = scene.focus_order.map((move) => ({
    kind: move.kind,
    box: move.bbox === null ? null : boxInFrame(move.bbox),
    start: move.start * timing.moveScale,
    duration: move.duration * timing.moveScale,
  }));
  return cameraTimeline(moves, timing.frameCount);
}

function coversPicture(box: BBox): boolean {
  return box.x <= 0 && box.y <= 0 && box.x + box.w >= 1 && box.y + box.h >= 1;
}

// Stage 3b: the scene's caption cues. When captions are not drawn, the font need not cover them.
function resolveCues(scene: Scene, frameCount: number, input: CompileInput, found: RenderIssue[]): Pick<ResolvedScene, 'cues' | 'wordTimingProblem'> | null {
  const drawn = input.options.burnedCaptions;
  const result = cutSceneCues(scene.narration.text, frameCount, CAPTION_STYLE, input.metrics, { drawn, words: input.clips?.get(scene.id)?.words });
  if (result.ok) {
    return { cues: result.cues, wordTimingProblem: result.wordTimingProblem };
  }
  const problem = result.problem;
  if (problem.code === 'uncovered_characters') {
    found.push(issues.narrationUncovered(scene.id, problem.characters));
  } else {
    found.push(issues.narrationTooDense(scene.id, problem.cueCount, problem.frameCount));
  }
  return null;
}

// Stage 3: one scene, collecting every issue it has, in the order of the table in the plan.
function resolveScene(
  scene: Scene,
  unitsById: ReadonlyMap<string, SourceUnit>,
  usable: UsableBrand | null,
  input: CompileInput,
  found: RenderIssue[],
): ResolvedScene | null {
  const clip = input.clips?.get(scene.id);
  const timing = sceneTiming(scene, clip);
  if (timing === null) {
    found.push(issues.sceneDurationInvalid(scene.id, scene.duration));
  }
  const unit = unitsById.get(scene.source_unit_id);
  if (unit === undefined) {
    found.push(issues.unknownUnit(scene.id, scene.source_unit_id));
  }
  let visual: Visual | null = null;
  if (unit !== undefined) {
    visual = isDrawnUnit(input.deck, unit) ? resolveDrawing(scene, unit, input, usable, found) : resolvePicture(scene, unit, input, found);
  }
  if (timing === null) {
    return null;
  }
  if (clip !== undefined && !movesFitAudio(scene, clip.durationMs)) {
    found.push(issues.cameraTimesInvalid(scene.id));
    return null;
  }
  const captions = resolveCues(scene, timing.frameCount, input, found);
  if (visual === null || captions === null) {
    return null;
  }
  const segments = sceneSegments(scene, visual, unit?.kind === 'cell', timing);
  return { ...visual, scene, timing, clip, segments, ...captions };
}

// Stage 4: the watermark, drawn in the pinned font in the bottom-right margin (D14); frameAt
// decides its place.
function resolveWatermark(watermarkText: string | null, metrics: FontMetrics, found: RenderIssue[]): Watermark | null {
  const text = normalizeCaptionText(watermarkText ?? '');
  if (text === '') {
    return null;
  }
  const uncovered = uncoveredCharacters(text, metrics);
  if (uncovered.length > 0) {
    found.push(issues.watermarkUncovered(uncovered));
    return null;
  }
  const widthEm = textWidthEm(text, metrics);
  if (widthEm > issues.MAX_WATERMARK_WIDTH_EM) {
    found.push(issues.watermarkTooLong());
    return null;
  }
  return {
    text,
    width_em: widthEm,
    // 1/45 of the frame height: 24 px at 1080p.
    font_size: 1 / 45,
    padding_em: 0.3,
    text_opacity: 0.8,
    band_opacity: 0.4,
  };
}

// The scene's face, only when its audio is the very sound that was recorded with it.
function resolvePresenter(sceneId: string, input: CompileInput): ScenePresenter | null {
  const choice = input.presenter;
  const face = choice?.faces.get(sceneId);
  if (choice === undefined || face === undefined || input.clips?.get(sceneId)?.sha256 !== face.audioSha256) {
    return null;
  }
  return scenePresenter(face, choice, CAPTION_STYLE);
}

// Stage 6: scenes back to back from frame 0, cues numbered from 1 across the whole video.
function assembleManifest(input: CompileInput, resolved: ResolvedScene[], watermark: Watermark | null): RenderManifest {
  const scenes: RenderManifest['scenes'] = [];
  const cues: Cue[] = [];
  let firstFrame = 0;
  for (const item of resolved) {
    const frameCount = item.timing.frameCount;
    const clip = item.clip;
    const presenter = resolvePresenter(item.scene.id, input);
    scenes.push({
      id: item.scene.id,
      source_unit_id: item.scene.source_unit_id,
      first_frame: firstFrame,
      frame_count: frameCount,
      timing_source: item.timing.source,
      ...item.shown,
      picture_rect: item.pictureRect,
      camera: { interpolation: 'linear', segments: item.segments },
      // The key is left out, not set to undefined, so a silent video's manifest is unchanged.
      ...(clip === undefined ? {} : { audio: { path: clip.path, sha256: clip.sha256, duration_ms: clip.durationMs } }),
      ...(presenter === null ? {} : { presenter }),
    });
    for (const sceneCue of item.cues) {
      cues.push({
        index: cues.length + 1,
        scene_id: item.scene.id,
        start_frame: firstFrame + sceneCue.startFrame,
        end_frame: firstFrame + sceneCue.endFrame,
        lines: sceneCue.lines,
      });
    }
    firstFrame += frameCount;
  }
  const someSceneHasAudio = resolved.some((item) => item.clip !== undefined);
  const fonts = drawingFonts(resolved.flatMap((item) => [...item.faces]));
  return {
    format: RENDER_MANIFEST_FORMAT,
    plan_id: input.plan.id,
    plan_revision: input.plan.revision,
    deck_id: input.plan.deck_id,
    fps: 30,
    aspect: { width: 16, height: 9 },
    canvas_color: CANVAS_COLOR,
    total_frames: firstFrame,
    font: manifestFontPin(input.metrics),
    // Left out when every scene has a picture, so such a manifest is what it always was.
    ...(fonts.length > 0 ? { drawing_fonts: fonts } : {}),
    scenes,
    captions: { burned_in: input.options.burnedCaptions, style: { ...CAPTION_STYLE }, cues },
    watermark,
    ...(someSceneHasAudio ? { audio_track: { ...AUDIO_TRACK } } : {}),
  };
}

export function compileManifest(input: CompileInput): CompileResult {
  const clipIssues = checkClipLengths(input);
  if (clipIssues.length > 0) {
    return { status: 'refused', issues: clipIssues };
  }
  const boundIssues = checkBounds(input);
  if (boundIssues.length > 0) {
    return { status: 'refused', issues: boundIssues };
  }

  // Stage 2: the plan as a whole fits the deck and names each scene once.
  const found: RenderIssue[] = [];
  if (input.plan.deck_id !== input.deck.id) {
    found.push(issues.deckMismatch(input.plan.deck_id, input.deck.id));
  }
  found.push(...checkSceneIds(input.plan));

  const unitsById = new Map(input.deck.units.map((unit) => [unit.id, unit]));
  const usable = resolveBrand(input, unitsById, found);
  const resolved: ResolvedScene[] = [];
  for (const scene of input.plan.scenes) {
    const resolvedScene = resolveScene(scene, unitsById, usable, input, found);
    if (resolvedScene !== null) {
      resolved.push(resolvedScene);
    }
  }

  const watermark = resolveWatermark(input.options.watermarkText, input.metrics, found);

  // Stage 5: the number of camera segments, over the scenes that could be resolved.
  const segmentCount = resolved.reduce((sum, item) => sum + item.segments.length, 0);
  if (segmentCount > issues.MAX_CAMERA_SEGMENTS) {
    found.push(issues.tooComplex(segmentCount));
  }

  if (found.length > 0) {
    return { status: 'refused', issues: found };
  }
  const manifest = assembleManifest(input, resolved, watermark);
  checkCompiledManifest(manifest);
  const captionNotes = resolved.flatMap((item) => (item.wordTimingProblem === undefined ? [] : [issues.captionsNotByWord(item.scene.id, item.wordTimingProblem)]));
  const facelessScenes = manifest.scenes.filter((scene) => scene.presenter === undefined && input.presenter?.faces.has(scene.id) === true);
  return { status: 'ready', manifest, captionNotes, facelessSceneIds: facelessScenes.map((scene) => scene.id) };
}

// A self-check before the manifest leaves this file: the full contract (the schema, which
// refuses NaN, Infinity and a zero picture size, and then the span rules). Every input
// problem is refused above with a typed issue, so a throw here is a bug in this file; it keeps
// such a manifest from ever being written or handed to the lowering.
export function checkCompiledManifest(manifest: RenderManifest): void {
  parseRenderManifest(manifest);
}
