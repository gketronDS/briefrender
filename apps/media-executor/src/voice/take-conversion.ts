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
const MIN_RECORDING_MS = 300;
// Bounds the WAV to 13 MB, whatever the recording holds. The seconds above the limit let
// measureClip tell a recording that is a little too long from one that goes on and on.
const MAX_CONVERTED_SECONDS = MAX_SCENE_AUDIO_MS / 1000 + 15;

// The reader is fixed and only local files are opened, as in the export (see audio-steps.ts). Two
// channels become one at the same loudness, also as there.
function convertArgs(recordingPath: string, demuxer: RecordingDemuxer, wavPath: string): string[] {
  return [
    ...['-nostdin', '-hide_banner', '-loglevel', 'error', '-y'],
    ...['-protocol_whitelist', 'file', '-f', demuxer, '-i', `file:${recordingPath}`],
    ...['-map', '0:a:0', '-map_metadata', '-1', '-t', String(MAX_CONVERTED_SECONDS)],
    ...['-af', 'aresample=48000:ochl=mono:rematrix_maxval=1', '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '1'],
    ...['-f', 'wav', `file:${wavPath}`],
  ];
}

const UNREADABLE = 'The recording could not be read as sound, so nothing was saved. Record the scene again.';

function conversionProblem(run: Exclude<ProgramRun, { outcome: 'finished' }>): string {
  switch (run.outcome) {
    case 'missing':
      return 'FFmpeg was not found, so the recording could not be saved; install FFmpeg, or put ffmpeg on PATH.';
    case 'exited':
      return UNREADABLE;
    default:
      return 'FFmpeg did not finish converting the recording, so nothing was saved. Try again.';
  }
}

export async function convertRecording(sceneId: string, recordingPath: string, demuxer: RecordingDemuxer, wavPath: string, tools: RecordingTools, timeoutMs = CONVERT_TIMEOUT_MS): Promise<ConvertedRecording> {
  const run = await runNativeProgram(tools.ffmpeg, convertArgs(recordingPath, demuxer, wavPath), { timeoutMs });
  if (run.outcome !== 'finished') {
    return { problem: conversionProblem(run) };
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
