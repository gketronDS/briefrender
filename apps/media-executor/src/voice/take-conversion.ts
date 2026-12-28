// Turns what a browser recorded into the WAV that is kept as a take. Browsers write webm, ogg or
// mp4, often without a length, and the voice step reads none of them as they are.
import { MAX_SCENE_AUDIO_MS } from '../../../../packages/contracts/src/render-manifest.ts';
import { runNativeProgram } from '../native-program.ts';
import type { ProgramRun } from '../native-program.ts';
import { measureClip } from './measure-clip.ts';

// FFmpeg's names for the readers of webm, ogg and mp4.
export type RecordingDemuxer = 'matroska' | 'ogg' | 'mov';

export interface RecordingTools {
  ffmpeg: string;
  ffprobe: string;
}

export type ConvertedRecording = { durationMs: number; mayBeDamaged: boolean } | { problem: string };

const CONVERT_TIMEOUT_MS = 60_000;
const VERSION_TIMEOUT_MS = 10_000;
const MIN_RECORDING_MS = 300;
// Bounds the WAV to 13 MB, whatever the recording holds. The seconds above the limit let
// measureClip tell a recording that is a little too long from one that goes on and on.
const MAX_CONVERTED_SECONDS = MAX_SCENE_AUDIO_MS / 1000 + 15;

// For a recording with a picture: nothing gets a later time than this. FFmpeg fills a jump in the
// times with silence, or with the same picture, and a jump of hours would fill the memory. A bit
// more than the longest WAV, so a recording with such a jump is still found to be too long.
const latestTime = `min(PTS\\,${MAX_CONVERTED_SECONDS + 5}/TB)`;
export const LATEST_TIME = { sound: `asetpts=${latestTime}`, picture: `setpts=${latestTime}` } as const;

const TO_MONO = 'aresample=48000:ochl=mono:rematrix_maxval=1';
// Sound that has a picture must keep the recording's clock, or the lips run ahead of it: silence
// fills the time before the first sound (first_pts) and every gap of more than 0.05 s (async).
const TO_MONO_IN_STEP = `${LATEST_TIME.sound},${TO_MONO}:async=1:min_hard_comp=0.05:first_pts=0`;

// The reader is fixed and only local files are opened, as in the export (see audio-steps.ts). Two
// channels become one at the same loudness, also as there.
function convertArgs(recordingPath: string, demuxer: RecordingDemuxer, wavPath: string, hasPicture: boolean): string[] {
  return [
    ...['-nostdin', '-hide_banner', '-loglevel', 'error', '-y'],
    ...['-protocol_whitelist', 'file', '-f', demuxer, '-i', `file:${recordingPath}`],
    ...['-map', '0:a:0', '-map_metadata', '-1', '-t', String(MAX_CONVERTED_SECONDS)],
    ...['-af', hasPicture ? TO_MONO_IN_STEP : TO_MONO, '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '1'],
    ...['-f', 'wav', `file:${wavPath}`],
  ];
}

// The end of every sentence about a failure that is not the recording's: it must not be thrown away.
export const MAY_BE_FINE = 'so nothing was saved. The recording itself may be fine: keep it';

// What FFmpeg prints when it cannot read what it was given, or finds no sound in it.
const BAD_RECORDING = /Invalid data found when processing input|Error opening input: End of file|matches no streams/;
export const DISK_FULL = /No space left on device|Disk quota exceeded/;

const UNREADABLE = 'The recording could not be read as sound, so nothing was saved. Record the scene again.';

// FFmpeg can be there and still not run, for example when a library that it needs is gone.
export async function ffmpegRuns(ffmpeg: string): Promise<boolean> {
  return (await runNativeProgram(ffmpeg, ['-version'], { timeoutMs: VERSION_TIMEOUT_MS })).outcome === 'finished';
}

// The recording is blamed only when FFmpeg works and says that it cannot read it: on that word a
// person throws a take away.
async function exitProblem(stderr: string, ffmpeg: string): Promise<string> {
  if (!(await ffmpegRuns(ffmpeg))) {
    return `FFmpeg does not work on this computer, ${MAY_BE_FINE}, install FFmpeg again, and try once more.`;
  }
  return BAD_RECORDING.test(stderr) ? UNREADABLE : `FFmpeg could not convert the recording, ${MAY_BE_FINE}, and try again.`;
}

async function conversionProblem(run: Exclude<ProgramRun, { outcome: 'finished' }>, ffmpeg: string): Promise<string> {
  switch (run.outcome) {
    case 'missing':
      return 'FFmpeg was not found, so the recording could not be saved; install FFmpeg, or put ffmpeg on PATH.';
    case 'exited':
      return exitProblem(run.stderr, ffmpeg);
    default:
      return 'FFmpeg did not finish converting the recording, so nothing was saved. Try again.';
  }
}

export interface ConvertOptions {
  // Whether the recording's picture is kept too (camera-conversion.ts).
  hasPicture?: boolean;
  timeoutMs?: number;
}

export async function convertRecording(sceneId: string, recordingPath: string, demuxer: RecordingDemuxer, wavPath: string, tools: RecordingTools, options: ConvertOptions = {}): Promise<ConvertedRecording> {
  const { hasPicture = false, timeoutMs = CONVERT_TIMEOUT_MS } = options;
  const run = await runNativeProgram(tools.ffmpeg, convertArgs(recordingPath, demuxer, wavPath, hasPicture), { timeoutMs });
  // Looked at first: a full disk can come with any exit code, and leaves only a part of the sound.
  if ('stderr' in run && DISK_FULL.test(run.stderr)) {
    return { problem: `The disk is full, ${MAY_BE_FINE}, free some space, and try again.` };
  }
  if (run.outcome !== 'finished') {
    return { problem: await conversionProblem(run, tools.ffmpeg) };
  }
  const measured = await measureClip(wavPath, 'recording.wav', sceneId, tools.ffprobe);
  if ('issue' in measured) {
    // A WAV with no sound in it has no length that can be measured.
    const isUnreadable = measured.issue.code === 'clip_unreadable';
    return { problem: isUnreadable ? UNREADABLE : `${measured.issue.message} Nothing was saved.` };
  }
  if (measured.durationMs < MIN_RECORDING_MS) {
    return { problem: `The recording is shorter than ${MIN_RECORDING_MS / 1000} seconds, so nothing was saved. Record the scene again.` };
  }
  // The WAV shows no sign of sound that was lost before it was written; FFmpeg says so here.
  const lostSound = run.stderr.trim() !== '';
  return { durationMs: measured.durationMs, mayBeDamaged: lostSound || measured.mayBeDamaged };
}
