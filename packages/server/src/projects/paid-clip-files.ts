// Which files of a job folder are paid clips, or the records beside them. Neither voice.json nor
// the record is asked: a clip was paid for also when both are damaged or missing.
import { demuxerForClip } from '../../../render/src/ffmpeg/audio-steps.ts';
import type { LocalFile } from './deck-files.ts';
import { MAX_FILE_BYTES } from './prepare-version.ts';
import { comparablePath, hasTooLongName, isPathTooLong } from './stored-path.ts';
import { UNKNOWN_MEDIA_TYPE, withSoundType } from './voice-media-type.ts';
import { isPaidClipPath } from './voice-paths.ts';

const LOOKS_PAID = /^(voice\/elevenlabs\/|paid-voice-)/;

export interface ChosenPaidClips {
  // In the order of their paths.
  clips: LocalFile[];
  // Paths of files that look like paid clips but cannot be kept: in a folder below
  // voice/elevenlabs/, with a name that cannot be stored, or too large.
  leftOut: string[];
}

export function choosePaidClips(files: readonly LocalFile[]): ChosenPaidClips {
  const candidates = files.filter((file) => looksPaid(file.path));
  const clips = candidates.filter(canBeKept).map(withStoredType);
  clips.sort((a, b) => (a.path < b.path ? -1 : 1));
  const leftOut = candidates.filter((file) => !canBeKept(file)).map((file) => file.path);
  return { clips, leftOut: leftOut.sort() };
}

// Wider than what can be kept, so that a clip in `Voice/ElevenLabs/` is at least named.
function looksPaid(path: string): boolean {
  const comparable = comparablePath(path);
  return LOOKS_PAID.test(comparable) && (isRecord(comparable) || demuxerForClip(comparable) !== null);
}

function canBeKept({ path, sizeBytes }: LocalFile): boolean {
  return isPaidClipPath(path) && !isPathTooLong(path) && !hasTooLongName(path) && sizeBytes <= MAX_FILE_BYTES;
}

function withStoredType(file: LocalFile): LocalFile {
  if (!isRecord(file.path)) {
    return withSoundType(file);
  }
  return file.mediaType === 'application/json' ? file : { ...file, mediaType: UNKNOWN_MEDIA_TYPE };
}

function isRecord(path: string): boolean {
  return path.endsWith('.json');
}
