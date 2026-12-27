// Why a plan cannot be rendered: one typed issue per problem, each with one plain sentence
// that says what is wrong and what to do. The compiler collects them; the command prints them.
import { quoted } from '../../contracts/src/printable-text.ts';
import { MAX_SCENE_AUDIO_MS } from '../../contracts/src/render-manifest.ts';
import { describeCharacters } from './font-metrics.ts';

// Bounds (D20). A longer or busier video is refused before any work starts, so a mistaken
// input cannot tie up the machine. Step 2 already caps a plan at 300 seconds.
export const MAX_SCENES = 60;
export const MAX_TOTAL_FRAMES = 18_000; // 600 seconds at 30 frames a second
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

// Text taken from an input file, shown exactly and on one line: JSON.stringify adds quotes and
// writes a line break, a quote or a control character as an escape.
export function printable(text: string): string {
  return JSON.stringify(text);
}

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
    `The audio of scene ${printable(sceneId)} lasts ${length} seconds; ` +
    `one scene's audio can last at most ${maxSeconds} seconds. Shorten its narration.`;
  return { code: 'audio_too_long', sceneId, message };
}

export function cameraTimesInvalid(sceneId: string): RenderIssue {
  const message = `Scene ${printable(sceneId)} has a planned length or camera times that cannot be fitted to its audio; run the plan step again.`;
  return { code: 'camera_times_invalid', sceneId, message };
}

export function deckMismatch(planDeckId: string, deckId: string): RenderIssue {
  const message = `plan.json was made from deck ${planDeckId}, but deck.json is deck ${deckId}; run the plan step again on this folder.`;
  return { code: 'deck_mismatch', sceneId: null, message };
}

// The manifest finds scenes and their cues by id, so each id must be used once.
export function duplicateSceneId(sceneId: string): RenderIssue {
  const message = `Scene ${printable(sceneId)} appears more than once in plan.json; run the plan step again.`;
  return { code: 'duplicate_scene_id', sceneId, message };
}

export function sceneDurationInvalid(sceneId: string, duration: number): RenderIssue {
  const message = `Scene ${sceneId} has no usable duration (${String(duration)}); run the plan step again.`;
  return { code: 'scene_duration_invalid', sceneId, message };
}

export function unknownUnit(sceneId: string, unitId: string): RenderIssue {
  const message = `Scene ${sceneId} shows ${unitId}, which is not in deck.json; run the plan step again on this folder.`;
  return { code: 'unknown_unit', sceneId, message };
}

export function missingSlidePicture(sceneId: string, unitId: string): RenderIssue {
  const message =
    `Scene ${sceneId} needs the picture of slide ${unitId}, but deck.json has none; ` +
    'run decompose again without --skip-slide-images, with LibreOffice installed.';
  return { code: 'missing_slide_picture', sceneId, message };
}

export function unsafePicturePath(sceneId: string, unitId: string, path: string): RenderIssue {
  const message = `The picture of slide ${unitId} (${printable(path)}) is not a path inside the job folder; refusing to read it.`;
  return { code: 'unsafe_picture_path', sceneId, message };
}

export function pictureUnreadable(sceneId: string, unitId: string, path: string): RenderIssue {
  const message = `The picture of slide ${unitId} (${path}) is missing or is not a PNG file; run decompose again.`;
  return { code: 'picture_unreadable', sceneId, message };
}

// Captions are drawn by default; the flag that keeps them in the sidecar files only also
// removes the need for the font to draw them (coordinator's ruling).
export function narrationUncovered(sceneId: string, characters: string[]): RenderIssue {
  const message =
    `Scene ${sceneId}: the narration uses characters the caption font (Inter) cannot draw: ${describeCharacters(characters)}; ` +
    'edit the narration, or render with --no-burned-captions.';
  return { code: 'uncovered_characters', sceneId, message };
}

export function watermarkUncovered(characters: string[]): RenderIssue {
  const message = `The watermark uses characters the caption font (Inter) cannot draw: ${describeCharacters(characters)}; choose other text.`;
  return { code: 'uncovered_characters', sceneId: null, message };
}

export function narrationTooDense(sceneId: string, cueCount: number, frameCount: number): RenderIssue {
  const message =
    `Scene ${sceneId}: the narration needs ${cueCount} caption cues but the scene has only ${frameCount} frames; ` +
    'shorten the narration or lengthen the scene.';
  return { code: 'narration_too_dense', sceneId, message };
}

// Not a refusal: the captions are then timed by word count. Shared by the check of the word
// times (in the media executor) and the compiler.
export function captionsNotByWord(sceneId: string, reason: string): string {
  return `Note: scene ${quoted(sceneId)}: its captions are timed by word count, because the word times of its audio cannot be used (${reason}).`;
}

export function watermarkTooLong(): RenderIssue {
  return { code: 'watermark_too_long', sceneId: null, message: 'The watermark text is too wide for the corner; use at most about 40 characters.' };
}
