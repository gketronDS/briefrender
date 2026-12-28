// Where the files of a voice track may lie in the job folder. Opening a project writes them
// back, so no path may ever take the place of deck.json, plan.json, voice.json or another
// document, or of a picture of the deck. The database repeats most of this (0005_voice_tracks.sql).
import { isSafeRelativePath } from '../../../contracts/src/safe-path.ts';
import { demuxerForClip } from '../../../render/src/ffmpeg/audio-steps.ts';
import { HALF_CHARACTER } from './deck-files.ts';
import { comparablePath } from './stored-path.ts';

// The voice command writes a clip's word times beside it: in voice/elevenlabs/, or in the job
// folder itself as `paid-voice-...` when that place could not take what was paid for.
const TIMING_PATH = /^(voice\/.+|paid-voice-[^/]+)\.json$/s;
// The two places where the voice command saves what was paid for, and looks for it again.
const PAID_PLACE = /^(voice\/elevenlabs\/|paid-voice-)[^/]+$/;
// plan.json/a.wav is no document, but its folder would stand in the way of plan.json.
const FOLDER_NAMED_LIKE_A_DOCUMENT = /\.json[^/]*\//;
// Only pictures of the deck lie there. No voice source writes to it.
const IN_PICTURE_FOLDER = /^assets\//;

// Nearly anywhere in the folder: `render` uses a recording wherever voice.json says it lies. The
// ending of a sound file is what keeps it apart from the documents.
export function isSoundPath(path: string): boolean {
  return staysInFolder(path) && demuxerForClip(path) !== null;
}

export function isTimingPath(path: string): boolean {
  return staysInFolder(path) && TIMING_PATH.test(path);
}

// A paid clip or the record beside it.
export function isPaidClipPath(path: string): boolean {
  return PAID_PLACE.test(path) && (isSoundPath(path) || isTimingPath(path));
}

function staysInFolder(path: string): boolean {
  if (!isSafeRelativePath(path) || HALF_CHARACTER.test(path)) {
    return false;
  }
  const comparable = comparablePath(path);
  return !FOLDER_NAMED_LIKE_A_DOCUMENT.test(comparable) && !IN_PICTURE_FOLDER.test(comparable);
}
