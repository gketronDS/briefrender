// The export: one manifest -> one video file, by exactly one FFmpeg run (D15). Before FFmpeg
// runs, the tools, the font and every picture are checked; after it, ffprobe checks the file
// against the manifest. The video is written under a temporary name and renamed into place
// only when it passed; whatever happens, no partial file and no temporary folder are left.
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { AudioTrack, RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { buildFfmpegInvocation, graphFileOptionFor } from '../../../packages/render/src/ffmpeg/filter-graph.ts';
import type { GraphFileOption } from '../../../packages/render/src/ffmpeg/filter-graph.ts';
import { lowerManifest } from '../../../packages/render/src/ffmpeg/lower.ts';
import type { EncoderSettings } from '../../../packages/render/src/ffmpeg/run-plan.ts';
import { printable } from '../../../packages/render/src/render-issues.ts';
import { checkFfmpeg, DEFAULT_FFMPEG_TOOLS, exportFailure, ffmpegRunFailure, probeAudio, probeVideo } from './ffmpeg-tools.ts';
import type { AudioProbe, ExportFailure, FfmpegBuild, FfmpegTools, VideoProbe } from './ffmpeg-tools.ts';
import { runNativeProgram } from './native-program.ts';

export interface ExportRequest {
  jobFolder: string;
  manifest: RenderManifest;
  size: { width: number; height: number };
  encoder: EncoderSettings;
  // A plain file name, written inside jobFolder.
  outputFileName: string;
  fontPath: string;
}

export interface ExportOptions {
  tools?: Partial<FfmpegTools>;
  timeoutMs?: number;
}

export type ExportResult =
  // `encoder` is the request's, as used for this video, so the build record cannot drift from it.
  // `audioProbe` is there only for a video with an audio track.
  | { status: 'exported'; videoPath: string; encoder: EncoderSettings; build: FfmpegBuild; probe: VideoProbe; audioProbe?: AudioProbe; fileSizeBytes: number; wallClockMs: number }
  | ExportFailure;

// The time limit grows with the video: 60 s plus 2 s per second of video (a 300 s video with
// 542 drawn lines took 94 s at 720p on 2 cores, measured).
export function exportTimeoutMs(totalFrames: number): number {
  return 60_000 + 2_000 * Math.ceil(totalFrames / 30);
}

function probeTimeoutMs(totalFrames: number): number {
  return 30_000 + 500 * Math.ceil(totalFrames / 30);
}

function errorCode(error: unknown): string {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return String(error);
}

// How the graph file is handed to this FFmpeg, chosen from its version; an unreadable version
// is refused, because the wrong option fails only after the work folder is made.
function chooseGraphOption(build: FfmpegBuild): { option: GraphFileOption } | ExportFailure {
  const option = graphFileOptionFor(build.version);
  if (option !== null) {
    return { option };
  }
  // JSON.stringify shows the string exactly, quotes and odd characters included; it is cut to
  // 100 characters so a strange build cannot fill the terminal.
  const shownVersion = JSON.stringify(build.version.slice(0, 100));
  const sentence =
    `The installed FFmpeg gives its version as ${shownVersion}, which cannot be read, so the way to pass it the filter graph cannot be chosen; ` +
    'install a release build of FFmpeg 6.1 or later.';
  return exportFailure('ffmpeg_version_unreadable', sentence);
}

async function checkFont(fontPath: string, manifest: RenderManifest): Promise<ExportFailure | null> {
  let actualSha256 = '';
  try {
    actualSha256 = createHash('sha256').update(await readFile(fontPath)).digest('hex');
  } catch {
    // An unreadable font is reported the same way as a different one.
  }
  if (actualSha256 === manifest.font.sha256) {
    return null;
  }
  const sentence =
    `The caption font file ${fontPath} is not the one the manifest pins (sha256 ${manifest.font.sha256.slice(0, 12)}...); ` +
    'restore packages/render/fonts/Inter-SemiBold.otf.';
  return exportFailure('font_mismatch', sentence);
}

// A job-relative path as its real path, which must be a file inside the job folder's real
// path. realpath follows symlinks, so a link that leads elsewhere is caught; FFmpeg is then
// given the real paths checked here.
async function resolveJobFile(realJobFolder: string, relativePath: string): Promise<{ path: string } | 'missing' | 'outside'> {
  let realFile: string;
  try {
    realFile = await realpath(resolve(realJobFolder, relativePath));
  } catch {
    return 'missing';
  }
  if (!realFile.startsWith(realJobFolder + sep)) {
    return 'outside';
  }
  const isFile = (await stat(realFile)).isFile();
  return isFile ? { path: realFile } : 'missing';
}

async function resolvePictures(jobFolder: string, manifest: RenderManifest): Promise<{ paths: string[] } | ExportFailure> {
  const realJobFolder = await realpath(jobFolder);
  const paths: string[] = [];
  for (const scene of manifest.scenes) {
    const picturePath = scene.picture.path;
    const resolved = await resolveJobFile(realJobFolder, picturePath);
    if (resolved === 'missing') {
      return exportFailure('picture_missing', `The picture ${picturePath} for scene ${scene.id} is missing from the job folder.`);
    }
    if (resolved === 'outside') {
      const sentence = `The picture ${picturePath} for scene ${scene.id} leads outside the job folder; refusing to read it.`;
      return exportFailure('picture_outside_job_folder', sentence);
    }
    paths.push(resolved.path);
  }
  return { paths };
}

// The clips of the scenes that have audio, in scene order (the order the lowering uses).
async function resolveClips(jobFolder: string, manifest: RenderManifest): Promise<{ paths: string[] } | ExportFailure> {
  const realJobFolder = await realpath(jobFolder);
  const paths: string[] = [];
  for (const scene of manifest.scenes) {
    if (scene.audio === undefined) {
      continue;
    }
    const clipName = `The audio ${printable(scene.audio.path)} for scene ${printable(scene.id)}`;
    const resolved = await resolveJobFile(realJobFolder, scene.audio.path);
    if (resolved === 'missing') {
      return exportFailure('audio_missing', `${clipName} is missing from the job folder.`);
    }
    if (resolved === 'outside') {
      return exportFailure('audio_outside_job_folder', `${clipName} leads outside the job folder; refusing to read it.`);
    }
    paths.push(resolved.path);
  }
  return { paths };
}

// The first way the file differs from what the manifest asks for, or null when it matches.
function describeMismatch(probe: VideoProbe, manifest: RenderManifest, size: { width: number; height: number }): string | null {
  const checks: [actual: string, expected: string][] = [
    [probe.codec, 'h264'],
    [`${probe.width}x${probe.height}`, `${size.width}x${size.height}`],
    [probe.pixelFormat, 'yuv420p'],
    [probe.frameRate, '30/1'],
    [`${probe.frames} frames`, `${manifest.total_frames} frames`],
  ];
  const mismatch = checks.find(([actual, expected]) => actual !== expected);
  if (mismatch === undefined) {
    return null;
  }
  return `The exported video has ${mismatch[0]}, where the manifest asks for ${mismatch[1]}, so it was not kept.`;
}

// The same for the audio stream, whose length must equal the video's within one frame.
function describeAudioMismatch(probe: AudioProbe, track: AudioTrack, totalFrames: number): string | null {
  const videoSeconds = totalFrames / 30;
  const lengthMatches = Math.abs(probe.durationSeconds - videoSeconds) <= 1 / 30;
  const wantedLength = `${videoSeconds.toFixed(2)} s of audio`;
  const checks: [actual: string, expected: string][] = [
    [`${probe.codec} audio`, `${track.codec} audio`],
    [`${probe.sampleRate} Hz audio`, `${track.sample_rate_hz} Hz audio`],
    [`${probe.channels} audio channel(s)`, `${track.channels} audio channel(s)`],
    [lengthMatches ? wantedLength : `${probe.durationSeconds.toFixed(2)} s of audio`, wantedLength],
  ];
  const mismatch = checks.find(([actual, expected]) => actual !== expected);
  if (mismatch === undefined) {
    return null;
  }
  return `The exported video has ${mismatch[0]}, where the manifest asks for ${mismatch[1]}, so it was not kept.`;
}

interface RunContext {
  request: ExportRequest;
  tools: FfmpegTools;
  build: FfmpegBuild;
  graphOption: GraphFileOption;
  picturePaths: string[];
  clipPaths: string[];
  workDir: string;
  partialPath: string;
  timeoutMs: number;
}

// Writes the text and graph files, runs FFmpeg once, probes the result and renames it into place.
async function runAndKeep(context: RunContext, startedAt: number): Promise<ExportResult> {
  const { request, tools, build, workDir, partialPath } = context;
  const plan = lowerManifest(request.manifest, request.size, request.encoder);
  const paths = {
    picturePaths: context.picturePaths,
    clipPaths: context.clipPaths,
    fontPath: request.fontPath,
    textDir: workDir,
    graphPath: join(workDir, 'graph.txt'),
    outputPath: partialPath,
  };
  const invocation = buildFfmpegInvocation(plan, paths, context.graphOption);
  for (const file of invocation.files) {
    await writeFile(file.path, file.content);
  }

  const run = await runNativeProgram(tools.ffmpeg, invocation.args, { timeoutMs: context.timeoutMs });
  if (run.outcome !== 'finished') {
    return ffmpegRunFailure(run);
  }

  const probed = await probeVideo(partialPath, tools, probeTimeoutMs(request.manifest.total_frames));
  if (probed.status === 'failed') {
    return { status: 'failed', code: 'output_check_failed', message: `The exported video could not be checked (${probed.message}), so it was not kept.` };
  }
  const mismatch = describeMismatch(probed.probe, request.manifest, request.size);
  if (mismatch !== null) {
    return { status: 'failed', code: 'output_check_failed', message: mismatch };
  }

  const audioTrack = request.manifest.audio_track;
  let audioProbe: AudioProbe | undefined;
  if (audioTrack !== undefined) {
    const audioProbed = await probeAudio(partialPath, tools, probeTimeoutMs(request.manifest.total_frames));
    if (audioProbed.status === 'failed') {
      return { status: 'failed', code: 'output_check_failed', message: `The exported video could not be checked (${audioProbed.message}), so it was not kept.` };
    }
    const audioMismatch = describeAudioMismatch(audioProbed.probe, audioTrack, request.manifest.total_frames);
    if (audioMismatch !== null) {
      return { status: 'failed', code: 'output_check_failed', message: audioMismatch };
    }
    audioProbe = audioProbed.probe;
  }

  const videoPath = join(request.jobFolder, request.outputFileName);
  await rename(partialPath, videoPath);
  const fileSizeBytes = (await stat(videoPath)).size;
  const wallClockMs = performance.now() - startedAt;
  return { status: 'exported', videoPath, encoder: request.encoder, build, probe: probed.probe, ...(audioProbe === undefined ? {} : { audioProbe }), fileSizeBytes, wallClockMs };
}

// A file-system error (a full disk, a folder where the video should go, a file that vanished)
// carries an errno code such as 'ENOSPC' or 'EISDIR'. Anything else is a bug and is not caught.
interface FileSystemError {
  code: string;
  syscall?: string;
  path?: string;
  dest?: string;
}

function asFileSystemError(error: unknown): FileSystemError | null {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string' && /^E[A-Z0-9]+$/.test(error.code)) {
    return error as Error & FileSystemError;
  }
  return null;
}

function exportWriteFailed(problem: FileSystemError, outputFileName: string): ExportFailure {
  // For a rename, the destination is the file the user cares about.
  const target = problem.dest ?? problem.path;
  const operation = problem.syscall === 'rename' ? 'rename to' : (problem.syscall ?? 'use');
  const where = target === undefined ? '' : `, ${operation} ${target}`;
  const sentence =
    `The export could not finish a file operation (${problem.code}${where}); ` +
    `check that the disk has room and that nothing else named ${outputFileName} is in the way.`;
  return exportFailure('export_write_failed', sentence);
}

export async function exportVideo(request: ExportRequest, options: ExportOptions = {}): Promise<ExportResult> {
  // A name with a folder in it would write outside the job folder; that is a caller's bug.
  if (basename(request.outputFileName) !== request.outputFileName || request.outputFileName.startsWith('.')) {
    throw new Error(`outputFileName must be a plain file name, not ${JSON.stringify(request.outputFileName)}`);
  }
  // The steps clean up after themselves (their finally block runs first); a file-system error
  // that escapes them becomes one plain sentence instead of a stack trace.
  try {
    return await checkAndExport(request, options);
  } catch (error) {
    const problem = asFileSystemError(error);
    if (problem === null) {
      throw error;
    }
    return exportWriteFailed(problem, request.outputFileName);
  }
}

// The partial file's name: '.<output name>.<12 hex digits>.partial'. The random part keeps two
// exports in the same folder from writing the same partial file.
function partialFileName(outputFileName: string): string {
  return `.${outputFileName}.${randomBytes(6).toString('hex')}.partial`;
}

function isPartialFileName(name: string, outputFileName: string): boolean {
  const prefix = `.${outputFileName}.`;
  const suffix = '.partial';
  if (!name.startsWith(prefix) || !name.endsWith(suffix)) {
    return false;
  }
  const randomPart = name.slice(prefix.length, name.length - suffix.length);
  return /^[0-9a-f]{12}$/.test(randomPart);
}

// A render stopped with Ctrl-C ends before its cleanup runs, so its partial video can stay in
// the job folder. Such files are ours by name, and the next export removes them first. (Two
// renders of one folder at the same time are not supported: the later one would remove the
// earlier one's partial file.) Only plain files are removed.
async function removeLeftoverPartialFiles(jobFolder: string, outputFileName: string): Promise<void> {
  const entries = await readdir(jobFolder, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile() && isPartialFileName(entry.name, outputFileName)) {
      await rm(join(jobFolder, entry.name), { force: true });
    }
  }
}

async function checkAndExport(request: ExportRequest, options: ExportOptions): Promise<ExportResult> {
  await removeLeftoverPartialFiles(request.jobFolder, request.outputFileName);
  const startedAt = performance.now();
  const tools: FfmpegTools = { ...DEFAULT_FFMPEG_TOOLS, ...options.tools };

  const checked = await checkFfmpeg(tools, request.encoder.encoder, request.manifest.audio_track !== undefined);
  if (checked.status === 'failed') {
    return checked;
  }
  const graphOption = chooseGraphOption(checked.build);
  if ('status' in graphOption) {
    return graphOption;
  }
  const fontProblem = await checkFont(request.fontPath, request.manifest);
  if (fontProblem !== null) {
    return fontProblem;
  }
  const pictures = await resolvePictures(request.jobFolder, request.manifest);
  if ('status' in pictures) {
    return pictures;
  }
  const clips = await resolveClips(request.jobFolder, request.manifest);
  if ('status' in clips) {
    return clips;
  }

  let workDir: string;
  try {
    workDir = await mkdtemp(join(tmpdir(), 'briefrender-export-'));
  } catch (error) {
    return exportFailure('work_folder_failed', `Cannot use a temporary folder for the export (${errorCode(error)}).`);
  }
  const partialPath = join(request.jobFolder, partialFileName(request.outputFileName));
  try {
    const context: RunContext = {
      request,
      tools,
      build: checked.build,
      graphOption: graphOption.option,
      picturePaths: pictures.paths,
      clipPaths: clips.paths,
      workDir,
      partialPath,
      timeoutMs: options.timeoutMs ?? exportTimeoutMs(request.manifest.total_frames),
    };
    return await runAndKeep(context, startedAt);
  } finally {
    // After a successful rename the partial file no longer exists; `force` ignores that.
    await rm(partialPath, { force: true }).catch(() => undefined);
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
