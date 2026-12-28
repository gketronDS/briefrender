// From a job folder to its render manifest: reads deck.json and plan.json, loads the voice and the
// speaker's camera files, measures the pictures and compiles. `render` makes the video from it and the script editor's
// player shows it, so both always see the same frames. It writes nothing.
import { createHash } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { LONG_TEXT, printableLine } from '../../../packages/contracts/src/printable-text.ts';
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { compileManifest, scenePicturePaths } from '../../../packages/render/src/compile-manifest.ts';
import type { CompileOptions, PictureSize } from '../../../packages/render/src/compile-manifest.ts';
import { loadCaptionFontMetrics } from '../../../packages/render/src/font-metrics.ts';
import { fileErrorCode } from '../../media-executor/src/brief-deck/safe-file.ts';
import { findPictureProblem } from '../../media-executor/src/ffmpeg-export.ts';
import { findJobPicture } from '../../media-executor/src/job-picture.ts';
import { readPngSize } from '../../media-executor/src/slide-images.ts';
import { loadPresenterTrack } from '../../media-executor/src/voice/presenter-file.ts';
import { loadVoiceTrack } from '../../media-executor/src/voice/voice-file.ts';
import type { VoiceEntry, VoiceTrack } from '../../media-executor/src/voice/voice-file.ts';
import { firstProblem } from './input-problem.ts';

// Reads one JSON input. Returns the parsed value, or the sentence that says why it cannot.
export async function readInput<T>(path: string, label: 'deck' | 'plan', kind: string, parse: (raw: unknown) => T): Promise<{ value: T } | { problem: string }> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === null) throw error;
    return { problem: `Cannot read ${label}: ${path} (${code})` };
  }
  try {
    return { value: parse(JSON.parse(text) as unknown) };
  } catch (error) {
    return { problem: `Cannot read ${label}: ${path} is not ${kind} (${firstProblem(error)})` };
  }
}

// A PNG gives its size in its first 24 bytes, so no more than that is read.
async function readPictureSize(path: string): Promise<PictureSize | null> {
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(24);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    return readPngSize(new Uint8Array(header.subarray(0, bytesRead)));
  } finally {
    await file.close();
  }
}

// Each picture the plan's scenes show, measured from its PNG header. A picture that leads out of
// the job folder is not opened; its path goes in `outside`. A picture that cannot be read or is
// not a PNG is left out of `sizes`; the compiler then reports it as picture_unreadable.
export function measurePictures(folder: string, deck: Deck, plan: VideoPlan): Promise<MeasuredPictures> {
  return measurePictureFiles(folder, scenePicturePaths(deck, plan));
}

interface MeasuredPictures {
  sizes: Map<string, PictureSize>;
  outside: string[];
}

export async function measurePictureFiles(folder: string, paths: string[]): Promise<MeasuredPictures> {
  const sizes = new Map<string, PictureSize>();
  const outside: string[] = [];
  for (const path of paths) {
    try {
      const picture = await findJobPicture(folder, path);
      if (picture.status === 'outside') {
        outside.push(path);
      }
      const size = picture.status === 'found' ? await readPictureSize(picture.realPath) : null;
      if (size !== null) {
        sizes.set(path, size);
      }
    } catch {
      // Left out on purpose; see above.
    }
  }
  return { sizes, outside };
}

export interface JobManifestOptions extends CompileOptions {
  noVoice: boolean;
  // With audio for some scenes only, the others are silent and keep their planned lengths.
  // `render` never asks for this: it refuses, so that no video is half-voiced by accident.
  useVoiceThatFits?: boolean;
}

// What `render` does when it is given no option.
export const RENDER_DEFAULTS: Readonly<JobManifestOptions> = { burnedCaptions: true, watermarkText: null, noVoice: false };

// What is said about the narration's audio, besides what the manifest holds.
export interface VoiceNotes {
  // Null when the video has no voice.
  sceneCount: number | null;
  captionNotes: string[];
  // Why `render` refuses this voice. Never filled without `useVoiceThatFits`.
  problems: string[];
  maybeDamaged: VoiceEntry[];
}

export type JobManifest =
  // `plan` is the one the manifest was compiled from.
  // `facelessSceneIds`: scenes with a camera file that is not shown, because their audio is not
  // the sound recorded with it.
  // `goneFaceSceneIds`: scenes with a camera file that the plan no longer has.
  | { status: 'ready'; manifest: RenderManifest; plan: VideoPlan; voice: VoiceNotes; facelessSceneIds: string[]; goneFaceSceneIds: string[] }
  // deck.json or plan.json cannot be read.
  | { status: 'unreadable'; problem: string }
  // Only the voice stands in the way: with noVoice the job may still compile.
  | { status: 'voice_refused'; problems: string[] }
  | { status: 'refused'; problems: string[] };

export async function readJobManifest(folder: string, options: Readonly<JobManifestOptions>): Promise<JobManifest> {
  const deckRead = await readInput(join(folder, 'deck.json'), 'deck', 'a deck', parseDeck);
  if ('problem' in deckRead) {
    return { status: 'unreadable', problem: deckRead.problem };
  }
  const planRead = await readInput(join(folder, 'plan.json'), 'plan', 'a video plan', parseVideoPlan);
  if ('problem' in planRead) {
    return { status: 'unreadable', problem: planRead.problem };
  }
  const deck = deckRead.value;
  const plan = planRead.value;

  const voice: VoiceTrack = options.noVoice ? { status: 'absent' } : await loadVoiceTrack(folder, plan);
  const voiceProblems = voice.status === 'refused' ? voice.issues.map((issue) => issue.message) : [];
  if (voice.status === 'refused' && options.useVoiceThatFits !== true) {
    return { status: 'voice_refused', problems: voiceProblems };
  }
  const clips = voice.status === 'absent' ? undefined : voice.clips;

  // Read also without a voice: the notes then name the scenes that lose their face. No face can
  // be shown then, so the camera files are not needed.
  const presenter = await loadPresenterTrack(folder, plan, { skipFiles: options.noVoice });
  if (presenter.status === 'refused') {
    return { status: 'refused', problems: presenter.problems };
  }

  const pictures = await measurePictures(folder, deck, plan);
  if (pictures.outside.length > 0) {
    const problems = pictures.outside.map((path) => `The picture ${printableLine(path, LONG_TEXT)} leads outside the job folder; refusing to read it.`);
    return { status: 'refused', problems };
  }
  const metrics = await loadCaptionFontMetrics();
  const { burnedCaptions, watermarkText } = options;
  const compiled = compileManifest({
    deck,
    plan,
    pictureSizes: pictures.sizes,
    metrics,
    options: { burnedCaptions, watermarkText },
    clips,
    presenter: presenter.status === 'absent' ? undefined : presenter.choice,
  });
  if (compiled.status === 'refused') {
    return { status: 'refused', problems: compiled.issues.map((issue) => issue.message) };
  }
  // Checked here, before `render` removes anything: the earlier video could not be made again
  // from a picture that has changed.
  const pictureProblem = await findPictureProblem(folder, compiled.manifest);
  if (pictureProblem !== null) {
    return { status: 'refused', problems: [pictureProblem] };
  }
  const voiceNotes: VoiceNotes = {
    sceneCount: clips?.size ?? null,
    captionNotes: [...(voice.status === 'absent' ? [] : voice.timingNotes), ...compiled.captionNotes],
    problems: voiceProblems,
    maybeDamaged: voice.status === 'ready' ? voice.maybeDamaged : [],
  };
  const goneFaceSceneIds = presenter.status === 'ready' ? presenter.goneSceneIds : [];
  return { status: 'ready', manifest: compiled.manifest, plan, voice: voiceNotes, facelessSceneIds: compiled.facelessSceneIds, goneFaceSceneIds };
}

// The exact text of manifest.json.
export function manifestText(manifest: RenderManifest): string {
  return JSON.stringify(manifest, null, 2) + '\n';
}

// The digest of that text, which render-report.json records.
export function manifestSha256(manifest: RenderManifest): string {
  return createHash('sha256').update(manifestText(manifest)).digest('hex');
}
