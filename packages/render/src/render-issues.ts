// Why a plan cannot be rendered: one typed issue per problem, each with one plain sentence
// that says what is wrong and what to do. The compiler collects them; the command prints them.
// Text from an input file goes through `quoted` or `printableLine`.
import { LONG_TEXT, printableLine, quoted } from '../../contracts/src/printable-text.ts';
import { MAX_SCENE_AUDIO_MS } from '../../contracts/src/render-manifest.ts';
import { describeCharacters } from './font-metrics.ts';
import type { DrawProblem } from './slide/draw-unit.ts';

// Bounds (D20). A longer or busier video is refused before any work starts, so a mistaken
// input cannot tie up the machine. Step 2 already caps a plan at 300 seconds.
export const MAX_SCENES = 60;
export const MAX_TOTAL_FRAMES = 18_000; // 600 seconds at 30 frames a second
// Measured at 1080p on FFmpeg 6.1.1: 60 scenes with 960 segments peak at 3.0 GB, ten scenes
// with 100 at 0.8 GB. The memory grows with the scenes, not the segments (see filter-graph.ts).
export const MAX_CAMERA_SEGMENTS = 1_000;
// About 40 characters of ordinary text; the watermark must stay inside its corner.
export const MAX_WATERMARK_WIDTH_EM = 24;

export type RenderIssueCode =
  | 'no_scenes'
  | 'too_many_scenes'
  | 'too_long'
  | 'too_complex'
  | 'audio_too_long'
  | 'camera_times_invalid'
  | 'deck_mismatch'
  | 'duplicate_scene_id'
  | 'scene_duration_invalid'
  | 'unknown_unit'
  | 'missing_slide_picture'
  | 'unsafe_picture_path'
  | 'picture_unreadable'
  | 'unsupported_font'
  | 'logo_unreadable'
  | 'element_not_drawable'
  | 'uncovered_characters'
  | 'narration_too_dense'
  | 'watermark_too_long';

export interface RenderIssue {
  code: RenderIssueCode;
  // The scene the issue is about, or null for the whole video.
  sceneId: string | null;
  message: string;
}

const SPLIT_ADVICE = 'Split the deck into smaller decks.';

export function noScenes(): RenderIssue {
  return { code: 'no_scenes', sceneId: null, message: 'The plan has no scenes, so there is nothing to render.' };
}

export function tooManyScenes(sceneCount: number): RenderIssue {
  const message = `The plan has ${sceneCount} scenes; at most ${MAX_SCENES} can be rendered in one video. ${SPLIT_ADVICE}`;
  return { code: 'too_many_scenes', sceneId: null, message };
}

export function tooLong(): RenderIssue {
  const seconds = MAX_TOTAL_FRAMES / 30;
  const message = `The video would be longer than ${seconds} seconds; at most ${seconds} seconds can be rendered in one video. ${SPLIT_ADVICE}`;
  return { code: 'too_long', sceneId: null, message };
}

export function tooComplex(segmentCount: number): RenderIssue {
  const message = `The plan has ${segmentCount} camera segments in all; at most ${MAX_CAMERA_SEGMENTS} can be rendered in one video. Shorten the plan.`;
  return { code: 'too_complex', sceneId: null, message };
}

// `durationMs` is null when the audio is known only to be over the limit.
export function audioTooLong(sceneId: string, durationMs: number | null): RenderIssue {
  const maxSeconds = MAX_SCENE_AUDIO_MS / 1000;
  const length = durationMs === null ? `more than ${maxSeconds}` : String(durationMs / 1000);
  const message =
    `The audio of scene ${quoted(sceneId)} lasts ${length} seconds; ` +
    `one scene's audio can last at most ${maxSeconds} seconds. Shorten its narration.`;
  return { code: 'audio_too_long', sceneId, message };
}

export function cameraTimesInvalid(sceneId: string): RenderIssue {
  const message = `Scene ${quoted(sceneId)} has a planned length or camera times that cannot be fitted to its audio; run the plan step again.`;
  return { code: 'camera_times_invalid', sceneId, message };
}

export function deckMismatch(planDeckId: string, deckId: string): RenderIssue {
  const message = `plan.json was made from deck ${printableLine(planDeckId)}, but deck.json is deck ${printableLine(deckId)}; run the plan step again on this folder.`;
  return { code: 'deck_mismatch', sceneId: null, message };
}

// The manifest finds scenes and their cues by id, so each id must be used once.
export function duplicateSceneId(sceneId: string): RenderIssue {
  const message = `Scene ${quoted(sceneId)} appears more than once in plan.json; run the plan step again.`;
  return { code: 'duplicate_scene_id', sceneId, message };
}

export function sceneDurationInvalid(sceneId: string, duration: number): RenderIssue {
  const message = `Scene ${printableLine(sceneId)} has no usable duration (${String(duration)}); run the plan step again.`;
  return { code: 'scene_duration_invalid', sceneId, message };
}

export function unknownUnit(sceneId: string, unitId: string): RenderIssue {
  const message = `Scene ${printableLine(sceneId)} shows ${printableLine(unitId)}, which is not in deck.json; run the plan step again on this folder.`;
  return { code: 'unknown_unit', sceneId, message };
}

export function missingSlidePicture(sceneId: string, unitId: string): RenderIssue {
  const message =
    `Scene ${printableLine(sceneId)} needs the picture of slide ${printableLine(unitId)}, but deck.json has none; ` +
    'run decompose again without --skip-slide-images, with LibreOffice installed.';
  return { code: 'missing_slide_picture', sceneId, message };
}

export function unsafePicturePath(sceneId: string, unitId: string, path: string): RenderIssue {
  const message = `The picture of slide ${printableLine(unitId)} (${quoted(path, LONG_TEXT)}) is not a path inside the job folder; refusing to read it.`;
  return { code: 'unsafe_picture_path', sceneId, message };
}

export function pictureUnreadable(sceneId: string, unitId: string, path: string): RenderIssue {
  const message = `The picture of slide ${printableLine(unitId)} (${printableLine(path, LONG_TEXT)}) is missing or is not a PNG file; run decompose again.`;
  return { code: 'picture_unreadable', sceneId, message };
}

export function unsupportedSlideFont(fontFamily: string): RenderIssue {
  const message = `The brand in deck.json names the font ${quoted(fontFamily)}, which slides cannot be drawn with; run the brief step again.`;
  return { code: 'unsupported_font', sceneId: null, message };
}

export function logoUnreadable(path: string, maxSidePx: number): RenderIssue {
  const message = `The logo ${quoted(path)} is missing, is not a PNG file, or is more than ${maxSidePx} pixels on a side; run the brief step again.`;
  return { code: 'logo_unreadable', sceneId: null, message };
}

export function tooManyElements(sceneId: string, elementCount: number, maxElements: number): RenderIssue {
  const message = `Scene ${printableLine(sceneId)} shows ${elementCount} elements; at most ${maxElements} can be drawn on a slide. Remove some from deck.json.`;
  return { code: 'element_not_drawable', sceneId, message };
}

export function undefinedElement(sceneId: string, elementId: string): RenderIssue {
  const message = `Scene ${printableLine(sceneId)} shows the element ${quoted(elementId)}, which deck.json does not define.`;
  return { code: 'element_not_drawable', sceneId, message };
}

export function elementNotDrawable(sceneId: string, problem: DrawProblem): RenderIssue {
  const message = `Scene ${printableLine(sceneId)}, ${problem.name} (element ${quoted(problem.elementId)}) ${problem.problem}`;
  return { code: 'element_not_drawable', sceneId, message };
}

// Captions are drawn by default; the flag that keeps them in the sidecar files only also
// removes the need for the font to draw them (coordinator's ruling).
export function narrationUncovered(sceneId: string, characters: string[]): RenderIssue {
  const message =
    `Scene ${printableLine(sceneId)}: the narration uses characters the caption font (Inter) cannot draw: ${describeCharacters(characters)}; ` +
    'edit the narration, or render with --no-burned-captions.';
  return { code: 'uncovered_characters', sceneId, message };
}

export function watermarkUncovered(characters: string[]): RenderIssue {
  const message = `The watermark uses characters the caption font (Inter) cannot draw: ${describeCharacters(characters)}; choose other text.`;
  return { code: 'uncovered_characters', sceneId: null, message };
}

export function narrationTooDense(sceneId: string, cueCount: number, frameCount: number): RenderIssue {
  const message =
    `Scene ${printableLine(sceneId)}: the narration needs ${cueCount} caption cues but the scene has only ${frameCount} frames; ` +
    'shorten the narration or lengthen the scene.';
  return { code: 'narration_too_dense', sceneId, message };
}

// Not a refusal: the captions are then timed by word count. Shared by the check of the word
// times (in the media executor) and the compiler.
export function captionsNotByWord(sceneId: string, reason: string): string {
  return `Note: scene ${quoted(sceneId)}: its captions are timed by word count, because the word times of its audio cannot be used (${reason}).`;
}

// Not a refusal either: without the sound recorded with the face, the lips would not match. The scene has
// other audio, or none that can be used, or the video is made without a voice.
export function presenterLeftOut(sceneId: string): string {
  return `Note: scene ${quoted(sceneId)}: it is shown without the speaker's face, because the video does not use the sound recorded with the camera.`;
}

// Nor this: presenter.json can be older than the plan, as when a video is made again from a shorter story.
export function goneSceneFaceLeftOut(sceneId: string): string {
  return `Note: scene ${quoted(sceneId)} is no longer in the plan, so its face is left out.`;
}

export function watermarkTooLong(): RenderIssue {
  return { code: 'watermark_too_long', sceneId: null, message: 'The watermark text is too wide for the corner; use at most about 40 characters.' };
}
