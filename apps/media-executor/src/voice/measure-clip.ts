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
  packets?: { pts_time?: string; duration_time?: string }[];
  format?: { duration?: string };
}

function lastPacketEnd(answer: ProbeAnswer): number {
  let end = 0;
  for (const packet of answer.packets ?? []) {
    const packetEnd = Number(packet.pts_time) + Number(packet.duration_time);
    // A packet with no time gives NaN, and is passed over.
    if (packetEnd > end) {
      end = packetEnd;
    }
  }
  return end;
}

// The reference takes the length in the header. For an MP3 with a varying bit rate and no
// length header that is a guess (15.2 s for 10 s of sound, measured), so when it disagrees with
// the packets, the packets decide.
function lengthInSeconds(answer: ProbeAnswer): number {
  const headerSeconds = Number(answer.format?.duration);
  const packetSeconds = lastPacketEnd(answer);
  const headerIsRight = Math.abs(headerSeconds - packetSeconds) <= HEADER_TOLERANCE_SECONDS;
  return headerIsRight ? headerSeconds : packetSeconds;
}

// `clipPath` is the real path to read; `file` is the name shown in a refusal.
export async function measureClip(clipPath: string, file: string, sceneId: string, ffprobe: string): Promise<{ durationMs: number } | { issue: VoiceIssue }> {
  const unreadable = { issue: clipUnreadable(sceneId, file) };
  const demuxer = demuxerForClip(file);
  if (demuxer === null) {
    return unreadable;
  }
  // The same reader and the same local-files-only rule as the export (see audio-steps.ts).
  const input = ['-protocol_whitelist', 'file', '-f', demuxer, '-i', `file:${clipPath}`];
  const wanted = ['-select_streams', 'a:0', '-read_intervals', `%+${LISTED_SECONDS}`, '-show_entries', 'packet=pts_time,duration_time:format=duration'];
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
    return { issue: clipTooLong(sceneId, durationMs) };
  }
  return durationMs >= 1 ? { durationMs } : unreadable;
}
