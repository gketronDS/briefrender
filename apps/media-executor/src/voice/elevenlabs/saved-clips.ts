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
import type { VoiceEntry } from '../voice-file.ts';
import { clipNotSaved } from '../voice-issues.ts';
import { wordsFromCharacters } from '../word-timing.ts';
import type { CharacterTiming } from '../word-timing.ts';
import { speechHttpRequest } from './client.ts';
import type { SpeechRequest } from './client.ts';
import { billedCharacters } from './prices.ts';

interface ClipPlace {
  folder: readonly string[];
  // What comes before the name of each file there.
  prefix: string;
}

const USUAL_PLACE: ClipPlace = { folder: ['voice', 'elevenlabs'], prefix: 'voice/elevenlabs/' };
// The job folder itself, for paid sound that the usual place cannot take. A later run looks in
// both, so what is saved here is not paid for again either.
const SECOND_PLACE: ClipPlace = { folder: [], prefix: 'paid-voice-' };

// What is sent for a narration: its words parted by single spaces, as the captions show them.
export function spokenText(narration: string): string {
  return normalizeCaptionText(narration);
}

interface ClipFiles {
  audioFile: string;
  recordFile: string;
}

function clipFiles(place: ClipPlace, sceneId: string, request: SpeechRequest): ClipFiles {
  const { url, body } = speechHttpRequest(request);
  const requestHash = createHash('sha256').update(`${url}\n${body}`).digest('hex');
  const base = `${place.prefix}${sceneId}-${requestHash.slice(0, 12)}`;
  return { audioFile: `${base}.mp3`, recordFile: `${base}.json` };
}

// 'outside' when the folder is a link that leads out of the job folder. Also writes and removes
// a small file, so that a full or read-only disk is found before anything is paid for.
export async function prepareClipFolder(realJobFolder: string): Promise<'ready' | 'outside'> {
  const folder = await makeJobSubfolder(realJobFolder, USUAL_PLACE.folder);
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

function errorCode(error: unknown): string {
  return error instanceof Error && 'code' in error ? String(error.code) : 'unexpected error';
}

export type SaveResult =
  // `usualPlaceProblem` is set when the job folder itself had to take the files, and
  // `recordProblem` when only the sound could be written.
  | { status: 'saved'; file: string; usualPlaceProblem: string | null; recordProblem: string | null }
  // Nothing could be written, for the reason each place gave.
  | { status: 'lost'; usualPlaceProblem: string; secondPlaceProblem: string };

// Writes one clip in one place, or says why that failed. The sound comes first: it is what was
// paid for, and it can be used without its record.
async function saveIn(place: ClipPlace, realJobFolder: string, { audioFile, recordFile }: ClipFiles, audio: Buffer, record: ClipRecord): Promise<{ recordProblem: string | null } | { problem: string }> {
  try {
    // Made again each time: it may have been deleted while the reply was on its way.
    if ((await makeJobSubfolder(realJobFolder, place.folder)) === 'outside') {
      return { problem: 'it leads outside the job folder' };
    }
    await writeFileAtomically(join(realJobFolder, audioFile), audio);
  } catch (error) {
    return { problem: errorCode(error) };
  }
  try {
    await writeFileAtomically(join(realJobFolder, recordFile), JSON.stringify(record, null, 2) + '\n');
    return { recordProblem: null };
  } catch (error) {
    return { recordProblem: errorCode(error) };
  }
}

// Never throws: the caller holds sound that was paid for, and must be told where it is.
export async function saveClip(realJobFolder: string, sceneId: string, request: SpeechRequest, audio: Buffer, timing: CharacterTiming | null): Promise<SaveResult> {
  const record = clipRecord(request, audio, timing);
  const usualFiles = clipFiles(USUAL_PLACE, sceneId, request);
  const usual = await saveIn(USUAL_PLACE, realJobFolder, usualFiles, audio, record);
  if ('recordProblem' in usual) {
    return { status: 'saved', file: usualFiles.audioFile, usualPlaceProblem: null, recordProblem: usual.recordProblem };
  }
  const secondFiles = clipFiles(SECOND_PLACE, sceneId, request);
  const second = await saveIn(SECOND_PLACE, realJobFolder, secondFiles, audio, record);
  if ('recordProblem' in second) {
    return { status: 'saved', file: secondFiles.audioFile, usualPlaceProblem: usual.problem, recordProblem: second.recordProblem };
  }
  return { status: 'lost', usualPlaceProblem: usual.problem, secondPlaceProblem: second.problem };
}

// The clip saved for exactly this request, or null when there is no file. A file that a person
// edited is found like any other, so that it is never sent for and written over; its word times
// no longer fit it, which loadWordTimes sees by the hash. One without a record has no word times.
async function findSavedClip(realJobFolder: string, sceneId: string, request: SpeechRequest): Promise<{ file: string; timingFile?: string } | null> {
  for (const place of [USUAL_PLACE, SECOND_PLACE]) {
    const { audioFile, recordFile } = clipFiles(place, sceneId, request);
    // A link that leads outside is found too: the caller's check then refuses it by name.
    if ((await resolveJobFile(realJobFolder, audioFile)) === 'missing') {
      continue;
    }
    const record = await readClipRecord(realJobFolder, recordFile);
    return record === null ? { file: audioFile } : { file: audioFile, timingFile: recordFile };
  }
  return null;
}

// True when the audio of a paid scene is not the audio that was paid for: someone trimmed it, say.
export async function wasEdited(realJobFolder: string, entry: VoiceEntry): Promise<boolean> {
  if (entry.driver !== 'elevenlabs' || entry.timing_file === undefined) {
    return false;
  }
  const record = await readClipRecord(realJobFolder, entry.timing_file);
  return record !== null && record.audio_sha256 !== entry.sha256;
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
