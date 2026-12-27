// The silence driver: a silent WAV of the plan's estimated length, for tests and for trying the
// audio path without a voice.
import { join } from 'node:path';
import { MAX_SCENE_AUDIO_MS } from '../../../../packages/contracts/src/render-manifest.ts';
import { makeJobSubfolder, writeFileAtomically } from '../job-files.ts';
import { generatedClipName } from './generated-clips.ts';
import { refused } from './voice-driver.ts';
import type { VoiceClipResult, VoiceDriver, VoiceRequest } from './voice-driver.ts';
import { plannedLengthUnusable, voiceFolderOutside } from './voice-issues.ts';
import { silentWav } from './wav.ts';

async function writeSilence(request: VoiceRequest): Promise<VoiceClipResult> {
  const seconds = request.plannedSeconds;
  // Also false for NaN. The upper limit bounds the memory used.
  const isUsable = seconds > 0 && seconds * 1000 <= MAX_SCENE_AUDIO_MS;
  if (!isUsable) {
    return refused(plannedLengthUnusable(request.sceneId));
  }
  // Its own folder, so it never replaces a recording the user put in voice/.
  const folder = await makeJobSubfolder(request.realJobFolder, ['voice', 'silence']);
  if (folder === 'outside') {
    return refused(voiceFolderOutside());
  }
  const wav = silentWav(seconds);
  const fileName = generatedClipName(request.sceneId, wav, '.wav');
  await writeFileAtomically(join(folder.path, fileName), wav);
  return { status: 'ready', file: `voice/silence/${fileName}` };
}

export function silenceDriver(): VoiceDriver {
  return { name: 'silence', voice: null, findsExistingFile: false, produce: writeSilence };
}
