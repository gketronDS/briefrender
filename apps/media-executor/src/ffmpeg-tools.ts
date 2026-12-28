// Checks for the installed FFmpeg, and the ffprobe check of an exported video. A missing tool,
// encoder or filter is a typed failure with one plain sentence; nothing is ever substituted (D18).
import { AUDIO_ENCODER, REQUIRED_AUDIO_FILTERS } from '../../../packages/render/src/ffmpeg/audio-steps.ts';
import { REQUIRED_PRESENTER_FILTERS } from '../../../packages/render/src/ffmpeg/presenter-steps.ts';
import { REQUIRED_FILTERS } from '../../../packages/render/src/ffmpeg/run-plan.ts';
import { runNativeProgram } from './native-program.ts';
import type { ProgramRun } from './native-program.ts';

export interface FfmpegTools {
  ffmpeg: string;
  ffprobe: string;
}

// Looked up on PATH.
export const DEFAULT_FFMPEG_TOOLS: FfmpegTools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };

// For the build record (D19): which FFmpeg made the video, and how it was built.
export interface FfmpegBuild {
  version: string;
  configuration: string;
}

export const EXPORT_FAILURE_CODES = [
  'ffmpeg_missing',
  'ffprobe_missing',
  'encoder_missing',
  'filter_missing',
  'font_mismatch',
  'picture_missing',
  'picture_outside_job_folder',
  'audio_missing',
  'audio_outside_job_folder',
  'presenter_missing',
  'presenter_outside_job_folder',
  'presenter_unusable',
  'picture_changed',
  'work_folder_failed',
  'ffmpeg_version_unreadable',
  'ffmpeg_too_old',
  'ffmpeg_failed',
  'ffmpeg_timed_out',
  'interrupted',
  'output_check_failed',
  'export_write_failed',
  'container_failed',
  'files_too_large',
] as const;
export type ExportFailureCode = (typeof EXPORT_FAILURE_CODES)[number];

export interface ExportFailure {
  status: 'failed';
  code: ExportFailureCode;
  message: string;
}

export const NO_VIDEO_WRITTEN = 'No video was written.';

// Every export failure but the output check says that no video was written.
export function exportFailure(code: ExportFailureCode, sentence: string): ExportFailure {
  return { status: 'failed', code, message: `${sentence} ${NO_VIDEO_WRITTEN}` };
}

// Loading a program for the first time from a slow disk, in a container too, can take over 10 s.
const TOOL_CHECK_TIMEOUT_MS = 30_000;

const FFMPEG_MISSING = 'FFmpeg was not found; install it (for example: sudo apt-get install ffmpeg) or put ffmpeg on PATH.';
export const FFPROBE_MISSING = 'ffprobe was not found; it comes with FFmpeg, so install FFmpeg or put ffprobe on PATH.';

// The last line of FFmpeg's error output that has text on it, cut to 300 characters.
export function lastErrorLine(stderr: string): string {
  const lines = stderr.split('\n').map((line) => line.trim());
  const lastLine = lines.filter((line) => line !== '').at(-1) ?? '(no error output)';
  return lastLine.slice(0, 300);
}

// The sentence for an FFmpeg run that did not finish. Shared by the checks and the export.
export function ffmpegRunFailure(run: Exclude<ProgramRun, { outcome: 'finished' }>): ExportFailure {
  switch (run.outcome) {
    case 'missing':
      return exportFailure('ffmpeg_missing', FFMPEG_MISSING);
    case 'timed_out':
      return exportFailure('ffmpeg_timed_out', `FFmpeg did not finish within ${run.timeoutMs / 1000} seconds and was stopped.`);
    case 'interrupted':
      return exportFailure('interrupted', 'The export was interrupted.');
    case 'exited':
      return exportFailure('ffmpeg_failed', `FFmpeg stopped with exit code ${run.exitCode}: ${lastErrorLine(run.stderr)}.`);
    case 'signalled':
      return exportFailure('ffmpeg_failed', `FFmpeg was stopped by ${run.signal}.`);
    case 'not_started':
      return exportFailure('ffmpeg_failed', `FFmpeg could not be run (${run.reason}).`);
  }
}

// `ffmpeg -version` starts 'ffmpeg version <version> Copyright ...' and has a line
// 'configuration: <the build's configure options>'.
function parseBuild(versionOutput: string): FfmpegBuild {
  const versionMatch = /^ffmpeg version (\S+)/m.exec(versionOutput);
  const configurationMatch = /^configuration: (.*)$/m.exec(versionOutput);
  return { version: versionMatch?.[1] ?? 'unknown', configuration: configurationMatch?.[1]?.trim() ?? '' };
}

// The filters are used as FFmpeg 6.1 has them. Gives '<major>.<minor>' for a release before 6.1,
// and null for a later one or a version with no release number (a build from git; see
// graphFileOptionFor).
export function tooOldRelease(version: string): string | null {
  const match = /^n?(\d+)\.(\d+)/.exec(version);
  if (match === null) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const isTooOld = major < 6 || (major === 6 && minor < 1);
  return isTooOld ? `${major}.${minor}` : null;
}

// `ffmpeg -filters` lists one filter a line: ' T.C perspective  V->V  Change the video perspective.'
function listedFilterNames(filtersOutput: string): Set<string> {
  const names = new Set<string>();
  for (const line of filtersOutput.split('\n')) {
    const match = /^\s*[A-Z.|]{2,}\s+(\S+)\s/.exec(line);
    if (match?.[1] !== undefined) {
      names.add(match[1]);
    }
  }
  return names;
}

async function runFfmpegCheck(tools: FfmpegTools, args: string[], signal: AbortSignal | undefined): Promise<{ output: string } | ExportFailure> {
  const run = await runNativeProgram(tools.ffmpeg, args, { timeoutMs: TOOL_CHECK_TIMEOUT_MS, signal });
  if (run.outcome !== 'finished') {
    return ffmpegRunFailure(run);
  }
  return { output: run.stdout };
}

export interface FfmpegCheckOptions {
  // The AAC encoder and the audio filters are asked for only when the video has an audio track.
  withAudio?: boolean;
  // Likewise the filters that show a speaker's face.
  withPresenter?: boolean;
  signal?: AbortSignal;
}

// In this order: ffmpeg -version (6.1 or later), the encoders, the filters, then ffprobe -version.
export async function checkFfmpeg(tools: FfmpegTools, encoder: string, options: FfmpegCheckOptions = {}): Promise<{ status: 'ready'; build: FfmpegBuild } | ExportFailure> {
  const { withAudio = false, withPresenter = false, signal } = options;
  const version = await runFfmpegCheck(tools, ['-hide_banner', '-version'], signal);
  if ('status' in version) {
    return version;
  }
  const build = parseBuild(version.output);
  const tooOld = tooOldRelease(build.version);
  if (tooOld !== null) {
    return exportFailure('ffmpeg_too_old', `The installed FFmpeg is version ${tooOld}, and this export needs 6.1 or later; install a newer FFmpeg.`);
  }

  const encoders = await runFfmpegCheck(tools, ['-hide_banner', '-encoders'], signal);
  if ('status' in encoders) {
    return encoders;
  }
  const neededEncoders = withAudio ? [encoder, AUDIO_ENCODER] : [encoder];
  const absentEncoder = neededEncoders.find((name) => !encoders.output.includes(` ${name} `));
  if (absentEncoder !== undefined) {
    const sentence = `The installed FFmpeg has no ${absentEncoder} encoder, and no other encoder is used instead; install an FFmpeg build that includes ${absentEncoder}.`;
    return exportFailure('encoder_missing', sentence);
  }

  const filters = await runFfmpegCheck(tools, ['-hide_banner', '-filters'], signal);
  if ('status' in filters) {
    return filters;
  }
  const present = listedFilterNames(filters.output);
  const neededFilters = [...REQUIRED_FILTERS, ...(withAudio ? REQUIRED_AUDIO_FILTERS : []), ...(withPresenter ? REQUIRED_PRESENTER_FILTERS : [])];
  const absent = neededFilters.filter((name) => !present.has(name));
  if (absent.length > 0) {
    const sentence = `The installed FFmpeg lacks the filters ${absent.join(', ')} that this export needs; install a full FFmpeg build (6.1 or later).`;
    return exportFailure('filter_missing', sentence);
  }

  const probeVersion = await runNativeProgram(tools.ffprobe, ['-version'], { timeoutMs: TOOL_CHECK_TIMEOUT_MS, signal });
  if (probeVersion.outcome === 'missing') {
    return exportFailure('ffprobe_missing', FFPROBE_MISSING);
  }
  if (probeVersion.outcome !== 'finished') {
    return exportFailure('ffprobe_missing', `ffprobe could not be run (${probeVersion.outcome}).`);
  }
  return { status: 'ready', build };
}

export interface VideoProbe {
  codec: string;
  width: number;
  height: number;
  pixelFormat: string;
  // As ffprobe writes it, for example '30/1'.
  frameRate: string;
  // Counted by decoding (-count_frames), not read from the header.
  frames: number;
  durationSeconds: number;
  // The colour rule the file is tagged with: range, matrix, primaries, transfer. A missing tag
  // is 'unknown', and a player then guesses.
  colour: string;
}

interface ProbeColourJson {
  color_range?: string;
  color_space?: string;
  color_primaries?: string;
  color_transfer?: string;
}

function describeColour(stream: ProbeColourJson): string {
  const tags = [stream.color_range, stream.color_space, stream.color_primaries, stream.color_transfer];
  return tags.map((tag) => tag ?? 'unknown').join(' ');
}

export interface AudioProbe {
  codec: string;
  sampleRate: number;
  channels: number;
  durationSeconds: number;
}

interface ProbeJson {
  streams?: ({ codec_name?: string; width?: number; height?: number; pix_fmt?: string; r_frame_rate?: string; nb_read_frames?: string } & ProbeColourJson)[];
  format?: { duration?: string };
}

export async function probeVideo(
  videoPath: string,
  tools: FfmpegTools,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ status: 'probed'; probe: VideoProbe } | { status: 'failed'; message: string }> {
  const args = [
    '-v',
    'error',
    '-count_frames',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=codec_name,width,height,pix_fmt,r_frame_rate,nb_read_frames,color_range,color_space,color_primaries,color_transfer:format=duration',
    '-of',
    'json',
    `file:${videoPath}`,
  ];
  const run = await runNativeProgram(tools.ffprobe, args, { timeoutMs, signal });
  if (run.outcome !== 'finished') {
    return { status: 'failed', message: `ffprobe did not read the video (${run.outcome})` };
  }
  let parsed: ProbeJson;
  try {
    parsed = JSON.parse(run.stdout) as ProbeJson;
  } catch {
    return { status: 'failed', message: 'ffprobe printed something that is not JSON' };
  }
  const stream = parsed.streams?.[0];
  if (stream === undefined) {
    return { status: 'failed', message: 'the file has no video stream' };
  }
  const probe: VideoProbe = {
    codec: stream.codec_name ?? '',
    width: stream.width ?? 0,
    height: stream.height ?? 0,
    pixelFormat: stream.pix_fmt ?? '',
    frameRate: stream.r_frame_rate ?? '',
    frames: Number(stream.nb_read_frames ?? 0),
    durationSeconds: Number(parsed.format?.duration ?? 0),
    colour: describeColour(stream),
  };
  return { status: 'probed', probe };
}

// The exported video's audio stream, from its header. A file with no audio stream is a failure.
export async function probeAudio(
  videoPath: string,
  tools: FfmpegTools,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ status: 'probed'; probe: AudioProbe } | { status: 'failed'; message: string }> {
  const entries = 'stream=codec_name,sample_rate,channels,duration';
  const args = ['-v', 'error', '-select_streams', 'a:0', '-show_entries', entries, '-of', 'json', `file:${videoPath}`];
  const run = await runNativeProgram(tools.ffprobe, args, { timeoutMs, signal });
  if (run.outcome !== 'finished') {
    return { status: 'failed', message: `ffprobe did not read the audio (${run.outcome})` };
  }
  let parsed: { streams?: { codec_name?: string; sample_rate?: string; channels?: number; duration?: string }[] };
  try {
    parsed = JSON.parse(run.stdout) as typeof parsed;
  } catch {
    return { status: 'failed', message: 'ffprobe printed something that is not JSON' };
  }
  const stream = parsed.streams?.[0];
  if (stream === undefined) {
    return { status: 'failed', message: 'the file has no audio stream' };
  }
  const probe: AudioProbe = {
    codec: stream.codec_name ?? '',
    sampleRate: Number(stream.sample_rate ?? 0),
    channels: stream.channels ?? 0,
    durationSeconds: Number(stream.duration ?? 0),
  };
  return { status: 'probed', probe };
}
