// The record saved beside a paid clip: what it was made from, and when each word is spoken.
// It names its audio and its text by hash, so times can never be used with another clip or
// another narration. Like every file in the folder it may have been edited, so it is checked
// again on each use.
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { z } from 'zod';
import { normalizeCaptionText } from '../../../../packages/render/src/captions.ts';
import { isSafeRelativePath } from '../../../../packages/render/src/compile-manifest.ts';
import type { SpokenWord } from '../../../../packages/render/src/scene-timing.ts';
import { resolveJobFile } from '../job-files.ts';
import { checkWordTimes, TimedWordSchema } from './word-timing.ts';

export const CLIP_RECORD_FORMAT = 'briefrender-voice-clip/1';
// Two minutes of speech is about 400 words, 30 KB.
const MAX_RECORD_BYTES = 1_000_000;

const hexSha256 = z.string().regex(/^[0-9a-f]{64}$/);

const ClipRecordSchema = z.object({
  format: z.literal(CLIP_RECORD_FORMAT),
  service: z.literal('elevenlabs'),
  voice: z.string(),
  model: z.string(),
  characters: z.number().int().min(0),
  // Of the text that was sent: the narration with every run of white space as one space.
  text_sha256: hexSha256,
  audio_sha256: hexSha256,
  // Null when the service gave no usable times; `words_problem` then says why.
  words: z.array(TimedWordSchema).nullable(),
  words_problem: z.string().max(300).nullable(),
});
export type ClipRecord = z.output<typeof ClipRecordSchema>;

export function textSha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

// Null when there is no such file in the job folder, or it is not a clip record.
export async function readClipRecord(realJobFolder: string, file: string): Promise<ClipRecord | null> {
  if (!isSafeRelativePath(file)) {
    return null;
  }
  const resolved = await resolveJobFile(realJobFolder, file);
  if (typeof resolved === 'string') {
    return null;
  }
  try {
    if ((await stat(resolved.path)).size > MAX_RECORD_BYTES) {
      return null;
    }
    const parsed = ClipRecordSchema.safeParse(JSON.parse(await readFile(resolved.path, 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    // Not JSON, or not readable. The clip itself can still be used, without word times.
    return null;
  }
}

export interface TimedClip {
  // Null when no record was saved with the clip.
  timingFile: string | null;
  audioSha256: string;
  durationMs: number;
}

// The word times for one clip and the narration as it stands now, or why there are none.
export async function loadWordTimes(realJobFolder: string, clip: TimedClip, narration: string): Promise<{ words: SpokenWord[] } | { problem: string }> {
  const record = clip.timingFile === null ? null : await readClipRecord(realJobFolder, clip.timingFile);
  if (record === null) {
    return { problem: 'the file that holds them is missing or damaged' };
  }
  if (record.audio_sha256 !== clip.audioSha256) {
    return { problem: 'they belong to another audio file' };
  }
  if (record.text_sha256 !== textSha256(normalizeCaptionText(narration))) {
    return { problem: 'they belong to another text' };
  }
  if (record.words === null) {
    return { problem: record.words_problem ?? 'the service gave none' };
  }
  return checkWordTimes(narration, record.words, clip.durationMs);
}
