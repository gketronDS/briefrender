// The files driver: the user's own recordings, voice/<scene id>.wav, .m4a, .mp3 or .aiff.
// It only looks; it writes nothing and changes nothing.
import { CLIP_EXTENSIONS } from '../../../../packages/render/src/ffmpeg/audio-steps.ts';
import { resolveJobFile } from '../job-files.ts';
import { refused } from './voice-driver.ts';
import type { VoiceClipResult, VoiceDriver, VoiceRequest } from './voice-driver.ts';
import { clipNotSupplied, severalClipsSupplied } from './voice-issues.ts';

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
    return refused(clipNotSupplied(request.sceneId));
  }
  // Which of two takes is meant cannot be known, so neither is chosen.
  return supplied.length === 1 ? { status: 'ready', file } : refused(severalClipsSupplied(request.sceneId, supplied));
}

export function filesDriver(): VoiceDriver {
  return { name: 'files', voice: null, findsExistingFile: true, produce: findClip };
}
