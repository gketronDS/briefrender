// The page's recordings: saving one as a take, putting a take in use, no longer using any, and where
// the speaker's face goes. What happens to the files is decided in apps/media-executor/src/voice
// (takes.ts, choose-take.ts, take-face.ts).
import { mkdtemp, rm } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { z } from 'zod';
import { quoted } from '../../packages/contracts/src/printable-text.ts';
import type { Scene, VideoPlan } from '../../packages/contracts/src/video-plan.ts';
import { fileSystemError } from '../cli/src/plan-files.ts';
import { PRESENTER_CORNERS, PRESENTER_SIZES } from '../../packages/render/src/presenter-layout.ts';
import type { VoiceTools } from '../cli/src/voice-command.ts';
import { withVoiceLock } from '../cli/src/voice-lock.ts';
import { chooseTake, clearRecording } from '../media-executor/src/voice/choose-take.ts';
import type { TakeProblem, TakeWork } from '../media-executor/src/voice/choose-take.ts';
import { convertCameraPicture } from '../media-executor/src/voice/camera-conversion.ts';
import { canNameFiles } from '../media-executor/src/voice/produce-voice.ts';
import { convertRecording } from '../media-executor/src/voice/take-conversion.ts';
import type { RecordingDemuxer } from '../media-executor/src/voice/take-conversion.ts';
import { removeFace, setPresenterLook, showFaceOfTake } from '../media-executor/src/voice/take-face.ts';
import { addTakes, readTakes } from '../media-executor/src/voice/takes.ts';
import type { NewTake } from '../media-executor/src/voice/takes.ts';
import { hasNarration, MAX_CLIP_BYTES, narrationSha256 } from '../media-executor/src/voice/voice-file.ts';
import { fingerprint, readRequest, readShownPlan, refusal } from './plan-actions.ts';
import { mediaTypeOf, saveBody } from './request-guard.ts';
import type { GuardProblem } from './request-guard.ts';
import type { PresenterRequest, Refusal, TakeChoiceRequest, TakeClearRequest } from './script-types.ts';

const sceneId = z.string().max(1_000);
const UploadHeadersSchema = z.object({
  'x-take-scene': sceneId,
  'x-take-plan': fingerprint,
  // The words that were on the page when the recording began (wordsSha256 of the scene). The plan can
  // have other words by now. Without this header the present words count.
  'x-take-words': z.string().regex(/^[0-9a-f]{64}$/).optional(),
  // Names this one recording. The page sends it again when the answer to the first try was lost.
  'x-take-recording': z.uuid().optional(),
});
const ClearRequestSchema = z.strictObject({ base_fingerprint: fingerprint, scene_id: sceneId });
const ChoiceRequestSchema = ClearRequestSchema.extend({ take: z.number().int().min(1), accept_other_words: z.boolean(), show_face: z.boolean().optional() });
const PresenterRequestSchema = z.strictObject({ base_fingerprint: fingerprint, corner: z.enum(PRESENTER_CORNERS), size: z.enum(PRESENTER_SIZES) });

// The programs a test replaces. The voice command itself has no use for ffmpeg.
export interface EditorTools extends VoiceTools {
  ffmpeg?: string;
}

export interface TakeContext {
  folder: string;
  tools: EditorTools | undefined;
  uploadsFolder: string;
  // Aborted when the editor ends: a recording that is still being sent is then cut off.
  ending: AbortSignal;
  // What was saved in this run of the editor, by the id of the recording.
  savedRecordings: Map<string, SavedTake>;
}

function refused(message: string): Refusal {
  return refusal('refused', [message]);
}

// The scene that a request names, in the plan that the page shows.
async function readShownScene(folder: string, expected: string, id: string): Promise<{ plan: VideoPlan; scene: Scene } | Refusal> {
  const shown = await readShownPlan(folder, expected);
  if (!('plan' in shown)) {
    return shown;
  }
  const { plan } = shown;
  const scene = plan.scenes.find((one) => one.id === id);
  if (scene === undefined) {
    return refused(`The plan has no scene ${quoted(id)}, so nothing was done.`);
  }
  if (!canNameFiles(scene, plan)) {
    return refused(`The id of scene ${quoted(id)} cannot name a recording, so nothing was done; run the plan step again.`);
  }
  return { plan, scene };
}

function withoutWords(scene: Scene): Refusal | null {
  return hasNarration(scene) ? null : refused(`There are no words in scene ${quoted(scene.id)}, so it has no recording. Nothing was done.`);
}

function cannotWrite(error: unknown): Refusal {
  const problem = fileSystemError(error);
  if (problem === null) throw error;
  return refused(`A file could not be read or written (${problem.code}), so this was stopped. No recording in the folder was lost.`);
}

// ── Saving a recording ───────────────────────────────────────────────────────

// The reader is chosen by the type that request-guard.ts let through, never guessed.
const FORMATS: ReadonlyMap<string, { demuxer: RecordingDemuxer; hasPicture: boolean }> = new Map([
  ['audio/webm', { demuxer: 'matroska', hasPicture: false }],
  ['audio/ogg', { demuxer: 'ogg', hasPicture: false }],
  ['audio/mp4', { demuxer: 'mov', hasPicture: false }],
  ['video/webm', { demuxer: 'matroska', hasPicture: true }],
  ['video/mp4', { demuxer: 'mov', hasPicture: true }],
]);

// 120 seconds at 20 Mb/s, several times what a browser writes for a camera.
export const MAX_CAMERA_UPLOAD_BYTES = 300_000_000;

const DAMAGE_NOTE = 'Part of the recording could not be read, so some sound may be missing. Listen to the take to its end.';

// A shorter one is hardly seen, and a camera can take that long to start.
const NOTICEABLE_STILL_MS = 1_000;

function stillPictureNotes(longestStillMs: number | null): string[] {
  if (longestStillMs === null || longestStillMs <= NOTICEABLE_STILL_MS) {
    return [];
  }
  const seconds = Math.round(longestStillMs / 1000);
  const time = seconds === 1 ? 'a second' : `${seconds} seconds`;
  return [`For about ${time} the camera gave no picture, so your face stands still there. Look at the take to its end.`];
}

const PICTURE_DAMAGE_NOTE = 'Part of the picture could not be read. Look at the take to its end.';
const NO_PICTURE_NOTE = 'No picture in the recording could be used, so only its sound was saved.';

export type SavedTake = { take: number; notes: string[] };

// `workFolder` is new, empty and only for this recording.
async function receiveTake(context: TakeContext, request: IncomingMessage, scene: Scene, words: string, workFolder: string): Promise<SavedTake | Refusal | GuardProblem> {
  // Asked before the recording is read, so that nobody waits for a refusal. The list itself is read
  // again when the take is added.
  const takesRead = await readTakes(context.folder);
  if ('problem' in takesRead) {
    return refused(takesRead.problem);
  }
  const uploadPath = join(workFolder, 'upload');
  const format = FORMATS.get(mediaTypeOf(request));
  const maxBytes = format?.hasPicture === true ? MAX_CAMERA_UPLOAD_BYTES : MAX_CLIP_BYTES;
  const received = await saveBody(request, uploadPath, maxBytes, { signal: context.ending });
  if ('status' in received) {
    return received;
  }
  if (received.size === 0 || format === undefined) {
    return refused('The recording is empty, so nothing was saved.');
  }
  const { demuxer, hasPicture } = format;
  const wavPath = join(workFolder, 'take.wav');
  const programs = { ffmpeg: context.tools?.ffmpeg ?? 'ffmpeg', ffprobe: context.tools?.ffprobe ?? 'ffprobe' };
  const converted = await convertRecording(scene.id, uploadPath, demuxer, wavPath, programs, { hasPicture });
  if ('problem' in converted) {
    return refused(converted.problem);
  }
  const notes = converted.mayBeDamaged ? [DAMAGE_NOTE] : [];
  let video: NewTake['video'];
  if (hasPicture) {
    // Made before anything is kept, so that sound and picture are kept together.
    const mp4Path = join(workFolder, 'take.mp4');
    const picture = await convertCameraPicture(uploadPath, demuxer, mp4Path, converted.durationMs, programs);
    if ('problem' in picture) {
      return refused(picture.problem);
    }
    if ('noPicture' in picture) {
      notes.push(NO_PICTURE_NOTE);
    } else {
      const { widthPx, heightPx, pictureCount } = picture;
      video = { sourcePath: mp4Path, widthPx, heightPx, pictureCount };
      notes.push(...(picture.mayBeDamaged ? [PICTURE_DAMAGE_NOTE] : []), ...stillPictureNotes(picture.longestStillMs));
    }
  }
  const newTake = { sceneId: scene.id, sourcePath: wavPath, extension: '.wav', durationMs: converted.durationMs, narrationSha256: words, origin: 'recorded', maybeDamaged: converted.mayBeDamaged, video } as const;
  const saved = await addTakes(context.folder, [newTake]);
  if ('problem' in saved) {
    return refused(saved.problem);
  }
  const [take] = saved.added;
  return { take: take?.number ?? 0, notes };
}

// Keeps the request's body as a new take. It never changes which audio a scene uses.
export async function saveTake(context: TakeContext, request: IncomingMessage): Promise<SavedTake | Refusal | GuardProblem> {
  const read = readRequest(UploadHeadersSchema, request.headers);
  if ('ok' in read) {
    return read;
  }
  const shown = await readShownScene(context.folder, read.value['x-take-plan'], read.value['x-take-scene']);
  if ('ok' in shown) {
    return shown;
  }
  const noWords = withoutWords(shown.scene);
  if (noWords !== null) {
    return noWords;
  }
  const recordingId = read.value['x-take-recording'];
  const savedBefore = recordingId === undefined ? undefined : context.savedRecordings.get(recordingId);
  if (savedBefore !== undefined) {
    return savedBefore;
  }
  const words = read.value['x-take-words'] ?? narrationSha256(shown.scene.narration.text);
  let workFolder: string | undefined;
  try {
    // Outside the job folder: a crash leaves nothing there that could be taken for a recording.
    workFolder = await mkdtemp(join(context.uploadsFolder, 'briefrender-take-'));
    const saved = await receiveTake(context, request, shown.scene, words, workFolder);
    if (recordingId !== undefined && 'take' in saved) {
      context.savedRecordings.set(recordingId, saved);
    }
    return saved;
  } catch (error) {
    const brokeOff = request.destroyed && !request.complete;
    if (brokeOff) {
      // Nobody is left to answer; the server lets such an error go.
      throw error;
    }
    return cannotWrite(error);
  } finally {
    if (workFolder !== undefined) {
      await rm(workFolder, { recursive: true, force: true });
    }
  }
}

// ── Using takes ──────────────────────────────────────────────────────────────

type Changed = { notes: string[] } | { problem: string };

function changedUnless(problem: TakeProblem): Changed {
  return problem ?? { notes: [] };
}

// Under the lock of the paid voice command, which reads and writes the same files.
async function changeRecording(context: TakeContext, plan: VideoPlan, change: (work: TakeWork) => Promise<Changed>): Promise<{ notes: string[] } | Refusal> {
  try {
    const work: TakeWork = { realJobFolder: context.folder, plan, ffprobe: context.tools?.ffprobe ?? 'ffprobe' };
    const locked = await withVoiceLock(context.folder, () => change(work), 'recordings');
    if (!locked.ok) {
      return refusal('refused', [locked.message, 'The recordings were not changed.']);
    }
    return 'problem' in locked.value ? refused(locked.value.problem) : locked.value;
  } catch (error) {
    return cannotWrite(error);
  }
}

export async function useTake(context: TakeContext, body: unknown): Promise<{ notes: string[] } | Refusal> {
  const read = readRequest(ChoiceRequestSchema, body);
  if ('ok' in read) {
    return read;
  }
  const choice: TakeChoiceRequest = read.value;
  const shown = await readShownScene(context.folder, choice.base_fingerprint, choice.scene_id);
  if ('ok' in shown) {
    return shown;
  }
  const { plan, scene } = shown;
  return withoutWords(scene) ?? changeRecording(context, plan, async (work) => {
    const problem = await chooseTake(work, scene, choice.take, choice.accept_other_words);
    // After voice.json: the face is bound to the sound that is now in use (see take-face.ts).
    return problem ?? showFaceOfTake(work, scene.id, choice.take, choice.show_face ?? true);
  });
}

// Also for a scene that has lost its words since it was recorded.
export async function clearTake(context: TakeContext, body: unknown): Promise<{ notes: string[] } | Refusal> {
  const read = readRequest(ClearRequestSchema, body);
  if ('ok' in read) {
    return read;
  }
  const clear: TakeClearRequest = read.value;
  const shown = await readShownScene(context.folder, clear.base_fingerprint, clear.scene_id);
  if ('ok' in shown) {
    return shown;
  }
  return changeRecording(context, shown.plan, async (work) => {
    const problem = await clearRecording(work, shown.scene);
    return problem ?? removeFace(work, shown.scene.id);
  });
}

// Where the speaker's face goes in the whole video, and how large it is.
export async function changeLook(context: TakeContext, body: unknown): Promise<{ notes: string[] } | Refusal> {
  const read = readRequest(PresenterRequestSchema, body);
  if ('ok' in read) {
    return read;
  }
  const { base_fingerprint: expected, corner, size }: PresenterRequest = read.value;
  const shown = await readShownPlan(context.folder, expected);
  if ('ok' in shown) {
    return shown;
  }
  return changeRecording(context, shown.plan, async (work) => changedUnless(await setPresenterLook(work, { corner, size })));
}
