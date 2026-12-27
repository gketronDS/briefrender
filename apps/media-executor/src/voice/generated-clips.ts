// The audio files that the say and silence drivers make: how they are named, and when one may
// be deleted. voice.json decides which clips count, so a run makes new files beside the old
// ones, and removes what is no longer used only after voice.json is settled.
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveJobFile } from '../job-files.ts';

// The name holds the start of the audio's hash: another take gets another name.
export function generatedClipName(sceneId: string, audio: Uint8Array, extension: string): string {
  const hash = createHash('sha256').update(audio).digest('hex');
  return `${sceneId}-${hash.slice(0, 12)}${extension}`;
}

// Only the folders of the free drivers. A recording lies in voice/ itself, and a paid clip in
// voice/elevenlabs/, so neither can match.
const FREE_CLIP = /^voice\/(say|silence)\/[A-Za-z0-9_-]+\.(aiff|wav)$/;

// Deletes those of `candidates` that nothing in `stillUsed` names. The paths may come from a
// voice.json that someone edited, so a path that goes through a link is left alone.
export async function removeUnusedClips(realJobFolder: string, candidates: string[], stillUsed: string[]): Promise<void> {
  for (const file of candidates) {
    if (!FREE_CLIP.test(file) || stillUsed.includes(file)) {
      continue;
    }
    const resolved = await resolveJobFile(realJobFolder, file);
    const isPlainFile = typeof resolved === 'object' && resolved.path === join(realJobFolder, file);
    if (isPlainFile) {
      await rm(resolved.path, { force: true });
    }
  }
}
