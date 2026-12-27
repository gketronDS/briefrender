// Turns the picture of a camera recording into the MP4 that is kept beside the take's WAV: H.264
// without sound, 30 pictures a second, upright, and in step with the WAV from the first picture
// to the last. take-conversion.ts makes that WAV from the same recording.
import { stat } from 'node:fs/promises';
import { MAX_PRESENTER_HEIGHT_PX, MAX_PRESENTER_WIDTH_PX, RENDER_FPS } from '../../../../packages/contracts/src/render-manifest.ts';
import { runNativeProgram } from '../native-program.ts';
import type { ProgramRun } from '../native-program.ts';
import { MAX_CAMERA_FILE_BYTES } from './presenter-file.ts';
import { DISK_FULL, ffmpegRuns, LATEST_TIME, MAY_BE_FINE } from './take-conversion.ts';
import type { RecordingDemuxer, RecordingTools } from './take-conversion.ts';

export interface CameraPicture {
  widthPx: number;
  heightPx: number;
  pictureCount: number;
  mayBeDamaged: boolean;
  // The longest time for which one picture is held, because the recording has no other. Null when
  // that could not be found out.
  longestStillMs: number | null;
}

// `noPicture`: the recording itself holds none that can be used, so trying again cannot help.
export type ConvertedPicture = CameraPicture | { noPicture: true } | { problem: string };

// 120 seconds of a noisy 1280x720 picture took 27 s on 4 busy cores.
const CONVERT_TIMEOUT_MS = 240_000;
const PROBE_TIMEOUT_MS = 30_000;
// The times of 120 seconds at 60 pictures a second are about 80 kB.
const MAX_TIMES_BYTES = 4_000_000;

// Half a second of pictures.
const KEY_PICTURE_EVERY = RENDER_FPS / 2;

// What browsers record. FFmpeg knows hundreds of other codecs, and nothing here needs them.
const CAMERA_CODECS: ReadonlySet<string> = new Set(['vp8', 'vp9', 'av1', 'h264', 'hevc']);
// A little more than 4K. Decoding a larger picture takes too much memory.
const MAX_SOURCE_PIXELS = 4096 * 2304;

interface StreamDescription {
  codec_name?: string;
  width?: number;
  height?: number;
  nb_frames?: string;
  color_space?: string;
  color_range?: string;
  side_data_list?: { rotation?: number }[];
}

// The first picture stream, or null when there is none that can be read. 'unknown': ffprobe
// itself did not do its work.
async function describePicture(path: string, demuxer: RecordingDemuxer, ffprobe: string): Promise<StreamDescription | null | 'unknown'> {
  const wanted = ['-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height,nb_frames,color_space,color_range:stream_side_data=rotation'];
  const input = ['-protocol_whitelist', 'file', '-f', demuxer, '-i', `file:${path}`];
  const run = await runNativeProgram(ffprobe, ['-v', 'error', ...wanted, '-of', 'json', ...input], { timeoutMs: PROBE_TIMEOUT_MS });
  if (run.outcome !== 'finished') {
    return run.outcome === 'exited' ? null : 'unknown';
  }
  try {
    const printed = JSON.parse(run.stdout) as { streams?: StreamDescription[] };
    return printed.streams?.[0] ?? null;
  } catch {
    return null;
  }
}

interface PictureTimes {
  packets?: { pts_time?: string }[];
  format?: { start_time?: string };
}

// The longest stretch of the take in which no new picture comes: before the first one, after the
// last one, or between two. The pictures are only listed and not decoded.
export async function longestStillMs(path: string, demuxer: RecordingDemuxer, durationMs: number, ffprobe: string): Promise<number | null> {
  const wanted = ['-select_streams', 'v:0', '-show_entries', 'packet=pts_time:format=start_time'];
  const input = ['-protocol_whitelist', 'file', '-f', demuxer, '-i', `file:${path}`];
  const run = await runNativeProgram(ffprobe, ['-v', 'error', ...wanted, '-of', 'json=compact=1', ...input], { timeoutMs: PROBE_TIMEOUT_MS, maxStdoutBytes: MAX_TIMES_BYTES });
  if (run.outcome !== 'finished') {
    return null;
  }
  let printed: PictureTimes;
  try {
    printed = JSON.parse(run.stdout) as PictureTimes;
  } catch {
    return null;
  }
  // FFmpeg counts from the first moment of sound or picture, and so does the take.
  const startSeconds = Number(printed.format?.start_time ?? 0);
  const times = (printed.packets ?? []).map(({ pts_time: seconds }) => (Number(seconds) - startSeconds) * 1000);
  const timesInTake = times.filter((time) => time > 0 && time < durationMs).sort((one, other) => one - other);
  let longest = 0;
  let previous = 0;
  for (const time of [...timesInTake, durationMs]) {
    longest = Math.max(longest, time - previous);
    previous = time;
  }
  return Math.round(longest);
}

function evenAtMost(length: number): number {
  // The small addition: 1920 * (720 / 1080) may come out as 1279.9999.
  return Math.max(2, Math.floor((length + 1e-6) / 2) * 2);
}

// The size of the MP4 for an upright picture of this size: never larger, and even on both sides.
export function cameraSize(width: number, height: number): { widthPx: number; heightPx: number } {
  const factor = Math.min(1, MAX_PRESENTER_WIDTH_PX / width, MAX_PRESENTER_HEIGHT_PX / height);
  return { widthPx: evenAtMost(width * factor), heightPx: evenAtMost(height * factor) };
}

type QuarterTurns = 0 | 1 | 2 | 3;

// How often the stored picture must be turned to the right by 90 degrees to be upright. ffprobe
// gives the angle to the left.
function quarterTurnsRight(stream: StreamDescription): QuarterTurns {
  const degreesLeft = stream.side_data_list?.find((data) => data.rotation !== undefined)?.rotation ?? 0;
  const turnsLeft = Math.round(degreesLeft / 90);
  return ((((-turnsLeft) % 4) + 4) % 4) as QuarterTurns;
}

const TURN_FILTERS: Readonly<Record<QuarterTurns, string[]>> = { 0: [], 1: ['transpose=clock'], 2: ['hflip', 'vflip'], 3: ['transpose=cclock'] };

// The names of the colour rules as ffprobe prints them, and as FFmpeg's `scale` takes them.
const COLOUR_RULES: ReadonlyMap<string, string> = new Map([
  ['bt709', 'bt709'], ['bt470bg', 'bt601'], ['smpte170m', 'bt601'], ['smpte240m', 'smpte240m'], ['fcc', 'fcc'], ['bt2020nc', 'bt2020'],
]);

// How `scale` is to read the colours, or '' for the tags of the pictures themselves. VP8 pictures have
// none: FFmpeg calls each of them SD colours of limited range, whatever the recording says. So
// what the recording says is handed on. A recording that says nothing is meant as SD.
function colourReading({ codec_name: codec, color_space: space = '', color_range: range = '' }: StreamDescription): string {
  if (codec !== 'vp8') {
    return '';
  }
  const rule = COLOUR_RULES.get(space);
  const isKnownRange = range === 'tv' || range === 'pc';
  return `${rule === undefined ? '' : `:in_color_matrix=${rule}`}${isKnownRange ? `:in_range=${range}` : ''}`;
}

interface PicturePlan {
  // Upright.
  widthPx: number;
  heightPx: number;
  turns: QuarterTurns;
  pictureCount: number;
  colourReading: string;
}

function pictureFilters({ widthPx, heightPx, turns, pictureCount, colourReading: reading }: PicturePlan): string {
  const isSideways = turns === 1 || turns === 3;
  const [storedWidth, storedHeight] = isSideways ? [heightPx, widthPx] : [widthPx, heightPx];
  return [
    LATEST_TIME.picture,
    // Picture k is the one that was seen at k/30 s. A late first picture is held back to 0.
    `fps=${RENDER_FPS}:start_time=0`,
    // The last picture is held as long as the sound goes on.
    `tpad=stop=${pictureCount}:stop_mode=clone`,
    `scale=${storedWidth}:${storedHeight}:flags=bicubic${reading}:out_color_matrix=bt709:out_range=tv`,
    'format=yuv420p',
    ...TURN_FILTERS[turns],
    // Browsers record square pixels. Others would be stored as they are, and look squeezed.
    'setsar=1',
    'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
  ].join(',');
}

// The angle that the recording states is taken off, as FFmpeg would write it into the MP4 too and
// a player would turn the upright picture once more.
const WITHOUT_ANGLE = ['-display_rotation', '0'];

function convertArgs(recordingPath: string, demuxer: RecordingDemuxer, mp4Path: string, plan: PicturePlan): string[] {
  return [
    ...['-nostdin', '-hide_banner', '-loglevel', 'error', '-y'],
    // A browser may change the picture's size on the way. FFmpeg would then start the filters
    // anew, and `fps` would count from 0 again; `scale` copes with it, as nothing before it
    // looks at the size. That is also why the picture is turned here and not by FFmpeg.
    ...['-reinit_filter', '0', '-noautorotate'],
    ...(plan.turns === 0 ? [] : WITHOUT_ANGLE),
    ...['-protocol_whitelist', 'file', '-f', demuxer, '-i', `file:${recordingPath}`],
    ...['-map', '0:v:0', '-map_metadata', '-1', '-vf', pictureFilters(plan), '-frames:v', String(plan.pictureCount)],
    // At most 5 Mb/s, so 120 seconds stay under MAX_CAMERA_FILE_BYTES. Without B-pictures the
    // first picture is at 0 for every player. A page that jumps to a picture must decode from the
    // key picture before it, so they are close together.
    ...['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-maxrate', '5M', '-bufsize', '10M', '-bf', '0', '-g', String(KEY_PICTURE_EVERY)],
    ...['-movflags', '+faststart', '-f', 'mp4', `file:${mp4Path}`],
  ];
}

const NOT_EXAMINED = { problem: `ffprobe did not finish looking at the picture, ${MAY_BE_FINE}, and try again.` };

// What FFmpeg prints when the recording holds no picture that it can read.
const BAD_PICTURE = /Invalid data found when processing input|Decode error rate|matches no streams/;

async function failedConversion(run: Exclude<ProgramRun, { outcome: 'finished' }>, ffmpeg: string): Promise<{ noPicture: true } | { problem: string }> {
  if (run.outcome === 'missing') {
    return { problem: 'FFmpeg was not found, so the recording could not be saved; install FFmpeg, or put ffmpeg on PATH.' };
  }
  if (run.outcome !== 'exited') {
    return { problem: `FFmpeg did not finish converting the picture, ${MAY_BE_FINE}, and try again when the computer has less to do.` };
  }
  // The picture is given up only when FFmpeg works and says that it cannot read it.
  if (BAD_PICTURE.test(run.stderr) && (await ffmpegRuns(ffmpeg))) {
    return { noPicture: true };
  }
  return { problem: `FFmpeg could not convert the picture, ${MAY_BE_FINE}, and try again.` };
}

// `durationMs` is the length of the take's WAV: the MP4 lasts as long, up to the next whole picture.
export async function convertCameraPicture(recordingPath: string, demuxer: RecordingDemuxer, mp4Path: string, durationMs: number, tools: RecordingTools, timeoutMs = CONVERT_TIMEOUT_MS): Promise<ConvertedPicture> {
  const source = await describePicture(recordingPath, demuxer, tools.ffprobe);
  if (source === 'unknown') {
    return NOT_EXAMINED;
  }
  const { codec_name: codec = '', width = 0, height = 0 } = source ?? {};
  if (source === null || !CAMERA_CODECS.has(codec) || width < 1 || height < 1 || width * height > MAX_SOURCE_PIXELS) {
    return { noPicture: true };
  }
  const turns = quarterTurnsRight(source);
  const isSideways = turns === 1 || turns === 3;
  const size = isSideways ? cameraSize(height, width) : cameraSize(width, height);
  const plan: PicturePlan = { ...size, turns, pictureCount: Math.ceil((durationMs * RENDER_FPS) / 1000), colourReading: colourReading(source) };

  const run = await runNativeProgram(tools.ffmpeg, convertArgs(recordingPath, demuxer, mp4Path, plan), { timeoutMs });
  // Looked at first: a full disk can come with any exit code.
  if ('stderr' in run && DISK_FULL.test(run.stderr)) {
    return { problem: `The disk is full, ${MAY_BE_FINE}, free some space, and try again.` };
  }
  if (run.outcome !== 'finished') {
    return failedConversion(run, tools.ffmpeg);
  }
  // FFmpeg can end well without having written a single picture.
  const made = await describePicture(mp4Path, 'mov', tools.ffprobe);
  if (made === 'unknown') {
    return NOT_EXAMINED;
  }
  const isComplete = made?.width === size.widthPx && made.height === size.heightPx && Number(made.nb_frames) === plan.pictureCount;
  if (!isComplete) {
    return { noPicture: true };
  }
  if ((await stat(mp4Path)).size > MAX_CAMERA_FILE_BYTES) {
    return { problem: `The picture of the recording is larger than ${MAX_CAMERA_FILE_BYTES / 1_000_000} MB, so nothing was saved. Record a shorter one, or without the camera.` };
  }
  const stillMs = await longestStillMs(recordingPath, demuxer, durationMs, tools.ffprobe);
  return { ...size, pictureCount: plan.pictureCount, mayBeDamaged: run.stderr.trim() !== '', longestStillMs: stillMs };
}
