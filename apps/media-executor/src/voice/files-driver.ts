// The files driver: the user's own recordings, voice/<scene id>.wav, .m4a, .mp3 or .aiff.
// It only looks; it writes nothing and changes nothing.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CLIP_EXTENSIONS } from '../../../../packages/render/src/ffmpeg/audio-steps.ts';
import { resolveJobFile } from '../job-files.ts';
import { refused } from './voice-driver.ts';
import type { VoiceClipResult, VoiceDriver, VoiceRequest } from './voice-driver.ts';
import { clipNotSupplied, recordingTypeUnsupported, severalClipsSupplied } from './voice-issues.ts';

// A file meant as the scene's recording but not found under its exact name, or null: its ending
// cannot be read, or it differs in capital letters, which matter on Linux and not on a Mac. No
// two scenes have ids that differ only in capitals (checkPlan).
async function findUnsupportedFile(request: VoiceRequest): Promise<string | null> {
  let names: string[];
  try {
    names = await readdir(join(request.realJobFolder, 'voice'));
  } catch {
    // No voice folder: nothing was supplied.
    return null;
  }
  const start = `${request.sceneId}.`.toLowerCase();
  const name = names.sort().find((candidate) => candidate.toLowerCase().startsWith(start));
  return name === undefined ? null : `voice/${name}`;
}

async function findClip(request: VoiceRequest): Promise<VoiceClipResult> {
  const supplied: string[] = [];
  for (const extension of CLIP_EXTENSIONS) {
    const file = `voice/${request.sceneId}${extension}`;
    // A link that leads outside counts as supplied: the caller's check then refuses it by name.
    const isThere = (await resolveJobFile(request.realJobFolder, file)) !== 'missing';
    if (isThere) {
      supplied.push(file);
    }
  }
  const [file] = supplied;
  if (file === undefined) {
    const unsupported = await findUnsupportedFile(request);
    return refused(unsupported === null ? clipNotSupplied(request.sceneId) : recordingTypeUnsupported(request.sceneId, unsupported));
  }
  // Which of two takes is meant cannot be known, so neither is chosen.
  return supplied.length === 1 ? { status: 'ready', file } : refused(severalClipsSupplied(request.sceneId, supplied));
}

export function filesDriver(): VoiceDriver {
  return { name: 'files', voice: null, findsExistingFile: true, produce: findClip };
}
