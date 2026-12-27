// voice.json: which audio file speaks each scene, and what it was made from. The voice command
// writes it and the render command reads it. Between the two, anyone may have edited it, the
// plan or the audio, so every entry is checked again before it is used.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { MAX_SCENE_AUDIO_MS } from '../../../../packages/contracts/src/render-manifest.ts';
import type { Scene, VideoPlan } from '../../../../packages/contracts/src/video-plan.ts';
import { normalizeCaptionText } from '../../../../packages/render/src/captions.ts';
import { isSafeRelativePath } from '../../../../packages/render/src/compile-manifest.ts';
import { demuxerForClip } from '../../../../packages/render/src/ffmpeg/audio-steps.ts';
import { captionsNotByWord, MAX_SCENES } from '../../../../packages/render/src/render-issues.ts';
import type { SceneClip } from '../../../../packages/render/src/scene-timing.ts';
import { resolveJobFile } from '../job-files.ts';
import { loadWordTimes } from './clip-record.ts';
import * as issues from './voice-issues.ts';
import type { VoiceIssue } from './voice-issues.ts';

export const VOICE_FILE = 'voice.json';
const VOICE_FILE_FORMAT = 'briefrender-voice/1';

// 60 entries take about 25 KB.
const MAX_VOICE_FILE_BYTES = 1_000_000;
// 120 seconds of 96 kHz, 32-bit stereo WAV is 92 MB.
export const MAX_CLIP_BYTES = 100_000_000;

const hexSha256 = z.string().regex(/^[0-9a-f]{64}$/);

const VoiceEntrySchema = z.object({
  scene_id: z.string(),
  // Relative to the job folder, with '/' separators.
  file: z.string(),
  sha256: hexSha256,
  // Its upper limit is checked apart, so a clip that is too long is refused by name.
  duration_ms: z.number().int().min(1),
  driver: z.enum(['say', 'files', 'silence', 'elevenlabs']),
  voice: z.string().max(64).nullable(),
  // Only for a paid voice: its model, and the file with the times of its words.
  model: z.string().max(100).optional(),
  timing_file: z.string().optional(),
  // Of the narration text exactly as it stands in plan.json.
  narration_sha256: hexSha256,
  // Present only when measuring found signs of lost sound; render then repeats the warning.
  maybe_damaged: z.literal(true).optional(),
});

const VoiceFileSchema = z.object({
  format: z.literal(VOICE_FILE_FORMAT),
  scenes: z.array(VoiceEntrySchema).max(MAX_SCENES),
});

export type VoiceEntry = z.output<typeof VoiceEntrySchema>;

export type VoiceTrack =
  | { status: 'absent' }
  // `maybeDamaged` holds the entries to warn about, `timingNotes` a sentence for each clip
  // whose word times cannot be used.
  | { status: 'ready'; clips: Map<string, SceneClip>; maybeDamaged: VoiceEntry[]; timingNotes: string[] }
  // `clips` and `timingNotes` are about the entries that do fit: `render` makes no video from them,
  // but the script editor's player shows how far a half-recorded job has come.
  | { status: 'refused'; issues: VoiceIssue[]; clips: Map<string, SceneClip>; timingNotes: string[] };

export function voiceFileText(entries: VoiceEntry[]): string {
  return JSON.stringify({ format: VOICE_FILE_FORMAT, scenes: entries }, null, 2) + '\n';
}

export function hasNarration(scene: Scene): boolean {
  return normalizeCaptionText(scene.narration.text) !== '';
}

export function narrationSha256(narration: string): string {
  return createHash('sha256').update(narration).digest('hex');
}

function errorCode(error: unknown): string | null {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : null;
}

// The text of voice.json, or null when there is none.
async function readVoiceText(path: string): Promise<{ text: string | null } | { issue: VoiceIssue }> {
  try {
    const found = await stat(path);
    if (!found.isFile() || found.size > MAX_VOICE_FILE_BYTES) {
      return { issue: issues.voiceFileInvalid('it is not a file of at most 1 MB') };
    }
    return { text: await readFile(path, 'utf8') };
  } catch (error) {
    const code = errorCode(error);
    if (code === null) throw error;
    return code === 'ENOENT' ? { text: null } : { issue: issues.voiceFileInvalid(code) };
  }
}

function parseVoiceText(text: string): { entries: VoiceEntry[] } | { issue: VoiceIssue } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // NaN and Infinity end here too: JSON has no such numbers.
    return { issue: issues.voiceFileInvalid('not valid JSON') };
  }
  const parsed = VoiceFileSchema.safeParse(raw);
  if (!parsed.success) {
    const problem = parsed.error.issues[0];
    const where = problem?.path.join('.') ?? '';
    return { issue: issues.voiceFileInvalid(`${where === '' ? '(top level)' : where}: ${problem?.message ?? 'invalid'}`) };
  }
  const entries = parsed.data.scenes;
  const sceneIds = new Set(entries.map((entry) => entry.scene_id));
  if (sceneIds.size !== entries.length) {
    return { issue: issues.voiceFileInvalid('a scene is listed twice') };
  }
  return { entries };
}

// Null when there is no voice.json.
export async function readVoiceEntries(jobFolder: string): Promise<{ entries: VoiceEntry[] } | { issue: VoiceIssue } | null> {
  const read = await readVoiceText(join(jobFolder, VOICE_FILE));
  if ('issue' in read) {
    return read;
  }
  return read.text === null ? null : parseVoiceText(read.text);
}

// Read in pieces, so a large file is never held in memory whole.
export async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

// One audio file named by a path from a file: checked to be inside the job folder and of a
// usable kind and size before any of it is read, then hashed.
export async function inspectClip(realJobFolder: string, sceneId: string, file: string): Promise<{ path: string; sha256: string } | { issue: VoiceIssue }> {
  if (!isSafeRelativePath(file)) {
    return { issue: issues.clipUnsafePath(sceneId, file) };
  }
  if (demuxerForClip(file) === null) {
    return { issue: issues.clipUnsupported(sceneId, file) };
  }
  const resolved = await resolveJobFile(realJobFolder, file);
  if (resolved === 'missing') {
    return { issue: issues.clipMissing(sceneId, file) };
  }
  if (resolved === 'outside') {
    return { issue: issues.clipOutsideJobFolder(sceneId, file) };
  }
  try {
    if ((await stat(resolved.path)).size > MAX_CLIP_BYTES) {
      return { issue: issues.clipTooBig(sceneId, file, MAX_CLIP_BYTES) };
    }
    return { path: resolved.path, sha256: await fileSha256(resolved.path) };
  } catch (error) {
    const code = errorCode(error);
    if (code === null) throw error;
    return { issue: issues.clipCannotBeRead(sceneId, file, code) };
  }
}

// One entry's clip, checked against the narrations as they are now (by scene id), or why it
// cannot be used.
export async function checkEntry(entry: VoiceEntry, realJobFolder: string, narrations: ReadonlyMap<string, string>): Promise<{ clip: SceneClip } | { issue: VoiceIssue }> {
  const sceneId = entry.scene_id;
  const narration = narrations.get(sceneId);
  if (narration === undefined) {
    return { issue: issues.unknownScene(sceneId) };
  }
  if (narrationSha256(narration) !== entry.narration_sha256) {
    return { issue: issues.narrationChanged(sceneId) };
  }
  if (entry.duration_ms > MAX_SCENE_AUDIO_MS) {
    return { issue: issues.clipTooLong(sceneId, entry.duration_ms) };
  }
  const inspected = await inspectClip(realJobFolder, sceneId, entry.file);
  if ('issue' in inspected) {
    return inspected;
  }
  if (inspected.sha256 !== entry.sha256) {
    return { issue: issues.clipChanged(sceneId, entry.file) };
  }
  return { clip: { path: entry.file, sha256: entry.sha256, durationMs: entry.duration_ms } };
}

// Adds the word times of a paid clip. Other voices report none, so nothing is said about them.
async function withWordTimes(clip: SceneClip, entry: VoiceEntry, realJobFolder: string, narration: string): Promise<{ clip: SceneClip; notes: string[] }> {
  if (entry.driver !== 'elevenlabs') {
    return { clip, notes: [] };
  }
  const timedClip = { timingFile: entry.timing_file ?? null, audioSha256: clip.sha256, durationMs: clip.durationMs };
  const loaded = await loadWordTimes(realJobFolder, timedClip, narration);
  if ('problem' in loaded) {
    return { clip, notes: [captionsNotByWord(entry.scene_id, loaded.problem)] };
  }
  return { clip: { ...clip, words: loaded.words }, notes: [] };
}

// What the render command uses: every entry's clip by scene id, or every reason it cannot be.
export async function loadVoiceTrack(jobFolder: string, plan: VideoPlan): Promise<VoiceTrack> {
  const read = await readVoiceEntries(jobFolder);
  if (read === null) {
    return { status: 'absent' };
  }
  if ('issue' in read) {
    return { status: 'refused', issues: [read.issue], clips: new Map(), timingNotes: [] };
  }
  const realJobFolder = await realpath(jobFolder);
  const narrations = new Map(plan.scenes.map((scene) => [scene.id, scene.narration.text]));
  const clips = new Map<string, SceneClip>();
  const timingNotes: string[] = [];
  const found: VoiceIssue[] = [];
  for (const entry of read.entries) {
    const checked = await checkEntry(entry, realJobFolder, narrations);
    if ('issue' in checked) {
      found.push(checked.issue);
    } else {
      const timed = await withWordTimes(checked.clip, entry, realJobFolder, narrations.get(entry.scene_id) ?? '');
      clips.set(entry.scene_id, timed.clip);
      timingNotes.push(...timed.notes);
    }
  }
  // The voice command writes an entry for every scene with narration. One is missing when the plan
  // or the file changed since, or when only some scenes have been recorded so far. Refused, so that
  // a video is never half-voiced by accident.
  const listed = new Set(read.entries.map((entry) => entry.scene_id));
  for (const scene of plan.scenes) {
    if (hasNarration(scene) && !listed.has(scene.id)) {
      found.push(issues.narrationWithoutAudio(scene.id));
    }
  }
  if (found.length > 0) {
    return { status: 'refused', issues: found, clips, timingNotes };
  }
  return { status: 'ready', clips, maybeDamaged: read.entries.filter((entry) => entry.maybe_damaged === true), timingNotes };
}
