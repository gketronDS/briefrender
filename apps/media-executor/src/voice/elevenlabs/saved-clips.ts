// The paid clips of a job folder. Each is saved the moment it arrives, with its record, under a
// name made from the scene and from everything that shaped the sound. So a run that stopped
// halfway, or a voice.json that was lost or replaced, never makes the same words be paid for
// twice, and a clip can never take the place of a recording, which lies in voice/ itself.
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeCaptionText } from '../../../../../packages/render/src/captions.ts';
import { makeJobSubfolder, resolveJobFile, writeFileAtomically } from '../../job-files.ts';
import { CLIP_RECORD_FORMAT, readClipRecord, textSha256 } from '../clip-record.ts';
import type { ClipRecord } from '../clip-record.ts';
import { refused } from '../voice-driver.ts';
import type { VoiceClipResult, VoiceDriver, VoiceRequest } from '../voice-driver.ts';
import { inspectClip } from '../voice-file.ts';
import { clipNotSaved } from '../voice-issues.ts';
import { wordsFromCharacters } from '../word-timing.ts';
import type { CharacterTiming } from '../word-timing.ts';
import { speechHttpRequest } from './client.ts';
import type { SpeechRequest } from './client.ts';
import { billedCharacters } from './prices.ts';

const FOLDER = ['voice', 'elevenlabs'] as const;

// What is sent for a narration: its words parted by single spaces, as the captions show them.
export function spokenText(narration: string): string {
  return normalizeCaptionText(narration);
}

function clipFiles(sceneId: string, request: SpeechRequest): { audioFile: string; recordFile: string } {
  const { url, body } = speechHttpRequest(request);
  const requestHash = createHash('sha256').update(`${url}\n${body}`).digest('hex');
  const base = `${FOLDER.join('/')}/${sceneId}-${requestHash.slice(0, 12)}`;
  return { audioFile: `${base}.mp3`, recordFile: `${base}.json` };
}

// 'outside' when the folder is a link that leads out of the job folder. Also writes and removes
// a small file, so that a full or read-only disk is found before anything is paid for.
export async function prepareClipFolder(realJobFolder: string): Promise<'ready' | 'outside'> {
  const folder = await makeJobSubfolder(realJobFolder, FOLDER);
  if (folder === 'outside') {
    return 'outside';
  }
  const probePath = join(folder.path, '.write-check');
  await writeFileAtomically(probePath, 'write check\n');
  await rm(probePath, { force: true });
  return 'ready';
}

function clipRecord(request: SpeechRequest, audio: Buffer, timing: CharacterTiming | null): ClipRecord {
  const timed = timing === null ? { problem: 'the service gave none that could be read' } : wordsFromCharacters(request.text, timing);
  return {
    format: CLIP_RECORD_FORMAT,
    service: 'elevenlabs',
    voice: request.voice,
    model: request.model,
    characters: billedCharacters(request.text),
    text_sha256: textSha256(request.text),
    audio_sha256: createHash('sha256').update(audio).digest('hex'),
    words: 'words' in timed ? timed.words : null,
    words_problem: 'problem' in timed ? timed.problem : null,
  };
}

// The sound is written first: it is what was paid for. prepareClipFolder must have run.
export async function saveClip(realJobFolder: string, sceneId: string, request: SpeechRequest, audio: Buffer, timing: CharacterTiming | null): Promise<void> {
  const { audioFile, recordFile } = clipFiles(sceneId, request);
  await rm(join(realJobFolder, recordFile), { force: true });
  await writeFileAtomically(join(realJobFolder, audioFile), audio);
  await writeFileAtomically(join(realJobFolder, recordFile), JSON.stringify(clipRecord(request, audio, timing), null, 2) + '\n');
}

// The clip saved for exactly this request, or null. A clip that no longer matches its record
// was changed since and does not count; one without a record is whole, but has no word times.
async function findSavedClip(realJobFolder: string, sceneId: string, request: SpeechRequest): Promise<{ file: string; timingFile?: string } | null> {
  const { audioFile, recordFile } = clipFiles(sceneId, request);
  if (typeof (await resolveJobFile(realJobFolder, audioFile)) === 'string') {
    return null;
  }
  const record = await readClipRecord(realJobFolder, recordFile);
  if (record === null) {
    return { file: audioFile };
  }
  const inspected = await inspectClip(realJobFolder, sceneId, audioFile);
  const isUnchanged = 'sha256' in inspected && inspected.sha256 === record.audio_sha256;
  return isUnchanged ? { file: audioFile, timingFile: recordFile } : null;
}

// The ElevenLabs voice as the rest of the voice step sees it: it only finds clips that were
// already paid for. Sending is done elsewhere (paid-run.ts), after the cost was confirmed.
export function savedClipDriver(voice: string, model: string): VoiceDriver {
  async function find(request: VoiceRequest): Promise<VoiceClipResult> {
    const text = spokenText(request.narration);
    const saved = await findSavedClip(request.realJobFolder, request.sceneId, { voice, model, text });
    return saved === null ? refused(clipNotSaved(request.sceneId)) : { status: 'ready', ...saved };
  }
  return { name: 'elevenlabs', voice, model, findsExistingFile: true, produce: find };
}
