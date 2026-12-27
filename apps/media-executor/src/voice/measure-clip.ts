// The length of one audio file, from ffprobe.
import { MAX_SCENE_AUDIO_MS } from '../../../../packages/contracts/src/render-manifest.ts';
import { demuxerForClip } from '../../../../packages/render/src/ffmpeg/audio-steps.ts';
import { runNativeProgram } from '../native-program.ts';
import { clipTooLong, clipUnreadable, ffprobeMissing } from './voice-issues.ts';
import type { VoiceIssue } from './voice-issues.ts';

const PROBE_TIMEOUT_MS = 60_000;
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

// `clipPath` is the real path to read; `file` is the name shown in a refusal.
export async function measureClip(clipPath: string, file: string, sceneId: string, ffprobe: string): Promise<{ durationMs: number; mayBeDamaged: boolean } | { issue: VoiceIssue }> {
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
    timeoutMs: PROBE_TIMEOUT_MS,
    maxStdoutBytes: MAX_ANSWER_BYTES,
  });
  if (run.outcome === 'missing') {
    return { issue: ffprobeMissing() };
  }
  if (run.outcome !== 'finished') {
    return unreadable;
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
