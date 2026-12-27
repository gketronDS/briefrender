// The length of one audio file, from ffprobe.
import { MAX_SCENE_AUDIO_MS } from '../../../../packages/contracts/src/render-manifest.ts';
import { demuxerForClip } from '../../../../packages/render/src/ffmpeg/audio-steps.ts';
import { runNativeProgram } from '../native-program.ts';
import type { ProgramRun } from '../native-program.ts';
import { clipNotMeasured, clipTooLong, clipUnreadable, ffprobeMissing, ffprobeUnusable } from './voice-issues.ts';
import type { VoiceIssue } from './voice-issues.ts';

const PROBE_TIMEOUT_MS = 60_000;
const VERSION_TIMEOUT_MS = 10_000;
// How ffprobe ends when it ran properly and could not read the file.
const FILE_REFUSED_EXIT_CODE = 1;
// A clip of 130 s has a few thousand packets, about 100 bytes each in ffprobe's answer.
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;
// Only the packets of this many seconds are listed: enough to know a clip is over the limit.
const LISTED_SECONDS = MAX_SCENE_AUDIO_MS / 1000 + 10;
// The header and the packets of a good file differ by a few encoder frames at most.
const HEADER_TOLERANCE_SECONDS = 0.1;

interface ProbeAnswer {
  // `flags` holds a C for a packet that ended early, as at the end of a cut-off WAV.
  packets?: { pts_time?: string; duration_time?: string; flags?: string }[];
  format?: { duration?: string };
}

// From the first packet's start to the last packet's end. An M4A can say that its sound starts
// late; the export plays every clip from its first sound (asetpts in audio-steps.ts), so the
// wait before it does not count.
function packetSpan(answer: ProbeAnswer): number {
  let start = Infinity;
  let end = 0;
  for (const packet of answer.packets ?? []) {
    const packetStart = Number(packet.pts_time);
    const packetEnd = packetStart + Number(packet.duration_time);
    // A packet with no time gives NaN, and is passed over.
    if (packetEnd > end) {
      // An AAC file starts with a packet before 0 that is decoded but never heard.
      start = Math.min(start, Math.max(0, packetStart));
      end = packetEnd;
    }
  }
  return end === 0 ? 0 : end - start;
}

function headerIsRight(answer: ProbeAnswer): boolean {
  return Math.abs(Number(answer.format?.duration) - packetSpan(answer)) <= HEADER_TOLERANCE_SECONDS;
}

// The reference takes the length in the header. For an MP3 with a varying bit rate and no
// length header that is a guess (15.2 s for 10 s of sound, measured), so when it disagrees with
// the packets, the packets decide.
function lengthInSeconds(answer: ProbeAnswer): number {
  return headerIsRight(answer) ? Number(answer.format?.duration) : packetSpan(answer);
}

// Signs that some sound was lost. None is proof (the MP3 above is whole), so the clip is still
// used, with a warning. `errorOutput` holds what ffprobe could not decode.
function looksDamaged(answer: ProbeAnswer, errorOutput: string): boolean {
  const hasShortPacket = (answer.packets ?? []).some((packet) => packet.flags?.includes('C') === true);
  return !headerIsRight(answer) || hasShortPacket || errorOutput.trim() !== '';
}

function howItEnded(run: Exclude<ProgramRun, { outcome: 'finished' }>): string {
  switch (run.outcome) {
    case 'missing':
      return 'it was not found';
    case 'timed_out':
      return `it did not finish within ${run.timeoutMs / 1000} seconds`;
    case 'interrupted':
      return 'it was interrupted';
    case 'exited':
      return `it stopped with exit code ${run.exitCode}`;
    case 'signalled':
      return `it was stopped by ${run.signal}`;
    case 'not_started':
      return `it could not be started: ${run.reason}`;
  }
}

// Null when ffprobe runs. It can be there and still not work, for example when a library that
// it needs is gone.
export async function ffprobeProblem(ffprobe: string): Promise<VoiceIssue | null> {
  const run = await runNativeProgram(ffprobe, ['-version'], { timeoutMs: VERSION_TIMEOUT_MS });
  if (run.outcome === 'missing') {
    return ffprobeMissing();
  }
  if (run.outcome !== 'finished') {
    return ffprobeUnusable(howItEnded(run));
  }
  return run.stdout.startsWith('ffprobe version ') ? null : ffprobeUnusable('it does not print its version');
}

// Why a measurement gave no answer. The file is blamed only when ffprobe itself works and ended
// as it does for a file it cannot read: a person may delete a file that was paid for on that word.
async function measuringIssue(run: Exclude<ProgramRun, { outcome: 'finished' }>, file: string, sceneId: string, ffprobe: string): Promise<VoiceIssue> {
  if (run.outcome === 'missing') {
    return ffprobeMissing();
  }
  if (run.outcome === 'exited') {
    const problem = await ffprobeProblem(ffprobe);
    if (problem !== null) {
      return problem;
    }
    if (run.exitCode === FILE_REFUSED_EXIT_CODE) {
      return clipUnreadable(sceneId, file);
    }
  }
  return clipNotMeasured(sceneId, file, howItEnded(run));
}

// `clipPath` is the real path to read; `file` is the name shown in a refusal.
export async function measureClip(
  clipPath: string,
  file: string,
  sceneId: string,
  ffprobe: string,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<{ durationMs: number; mayBeDamaged: boolean } | { issue: VoiceIssue }> {
  const unreadable = { issue: clipUnreadable(sceneId, file) };
  const demuxer = demuxerForClip(file);
  if (demuxer === null) {
    return unreadable;
  }
  // -count_frames makes ffprobe decode the sound, so errors in it are printed.
  // The same reader and the same local-files-only rule as the export (see audio-steps.ts).
  const input = ['-protocol_whitelist', 'file', '-f', demuxer, '-i', `file:${clipPath}`];
  const wanted = ['-count_frames', '-select_streams', 'a:0', '-read_intervals', `%+${LISTED_SECONDS}`, '-show_entries', 'packet=pts_time,duration_time,flags:format=duration'];
  const run = await runNativeProgram(ffprobe, ['-v', 'error', ...wanted, '-of', 'json=compact=1', ...input], {
    timeoutMs,
    maxStdoutBytes: MAX_ANSWER_BYTES,
  });
  if (run.outcome !== 'finished') {
    return { issue: await measuringIssue(run, file, sceneId, ffprobe) };
  }
  let answer: ProbeAnswer;
  try {
    answer = JSON.parse(run.stdout) as ProbeAnswer;
  } catch {
    return unreadable;
  }
  const durationMs = Math.round(lengthInSeconds(answer) * 1000);
  if (durationMs > MAX_SCENE_AUDIO_MS) {
    // Packets up to the end of the listing mean that the clip goes on past it.
    const listingWasCut = packetSpan(answer) >= LISTED_SECONDS - 1;
    return { issue: clipTooLong(sceneId, listingWasCut ? null : durationMs) };
  }
  return durationMs >= 1 ? { durationMs, mayBeDamaged: looksDamaged(answer, run.stderr) } : unreadable;
}
