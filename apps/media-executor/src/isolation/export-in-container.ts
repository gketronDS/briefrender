// Makes a video from a job folder whose pictures, sounds or camera videos may come from a stranger:
// like exportVideo, but FFmpeg and ffprobe run only inside a throwaway container
// (container-run.ts). The container gets copies of the files that the manifest names and nothing
// else. When it cannot run, there is no video; FFmpeg is never started here instead.
//
// For a job that a worker runs: `signal` stops the container, the container also ends by itself
// when its time is over, nothing is written outside the job folder, and running it twice for one
// folder makes the same video again. As with exportVideo, not twice at the same time.
import { createReadStream } from 'node:fs';
import { realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { RenderManifest } from '../../../../packages/contracts/src/render-manifest.ts';
import { inputPictures } from '../../../../packages/render/src/ffmpeg/lower.ts';
import {
  asFileSystemError,
  describeAudioMismatch,
  describeMismatch,
  exportTimeoutMs,
  exportWriteFailed,
  partialFileName,
  probeTimeoutMs,
  removeLeftoverPartialFiles,
} from '../ffmpeg-export.ts';
import type { ExportRequest, ExportResult } from '../ffmpeg-export.ts';
import { exportFailure } from '../ffmpeg-tools.ts';
import type { ExportFailure } from '../ffmpeg-tools.ts';
import { resolveJobFile } from '../job-files.ts';
import { runInContainer, shortReason } from './container-run.ts';
import type { ContainerRun } from './container-run.ts';
import { decodeMessage, encodeMessage } from './read-task-format.ts';
import { DEFAULT_READER_IMAGE } from './read-untrusted-file.ts';
import type { Isolation } from './read-untrusted-file.ts';
import { placeInFolder, VideoAnswerSchema } from './video-task-format.ts';
import type { VideoAnswer, VideoRequest } from './video-task-format.ts';

const MEGABYTE = 1_000_000;
// The container's folder for both is memory, 1 GB of it.
export const MAX_JOB_FILES_BYTES = 450 * MEGABYTE;
const MAX_VIDEO_BYTES = 450 * MEGABYTE;
const CHECK_TIMEOUT_MS = 120_000;
// For starting the container and for the files' way in and out.
const TRANSFER_TIME_MS = 120_000;
// FFmpeg starts several threads for every picture, more on a computer with many processors.
const MAX_PROCESSES = 4096;
// The path of make-video-task.ts in the image, whose code is in /app.
const VIDEO_COMMAND = ['node', '/app/apps/media-executor/src/isolation/make-video-task.ts'];

export interface ContainerExportOptions extends Isolation {
  timeoutMs?: number;
  // Aborting this stops the container; the export then fails with 'interrupted'.
  signal?: AbortSignal | undefined;
}

interface JobFile {
  path: string;
  realPath: string;
  size: number;
}

// The message of a failure can hold words that the container chose, so it is not safe to print as it
// is, and `failed` is never proof that a video cannot be made.
export async function exportVideoInContainer(request: ExportRequest, options: ContainerExportOptions = {}): Promise<ExportResult> {
  if (basename(request.outputFileName) !== request.outputFileName || request.outputFileName.startsWith('.')) {
    throw new Error(`outputFileName must be a plain file name, not ${JSON.stringify(request.outputFileName)}`);
  }
  try {
    return await exportAndKeep(request, options);
  } catch (error) {
    const problem = asFileSystemError(error);
    if (problem === null) {
      throw error;
    }
    return exportWriteFailed(problem, request.outputFileName);
  }
}

// Why the video cannot be made, or null when nothing stands in the way. Asked before an earlier
// video is removed, so that it stays when, for example, Docker is not running. Same warning about the
// words.
export async function findContainerExportProblem(request: ExportRequest, options: ContainerExportOptions = {}): Promise<string | null> {
  try {
    return await checkInContainer(request, options);
  } catch (error) {
    const problem = asFileSystemError(error);
    if (problem === null) {
      throw error;
    }
    return `The files in the job folder could not be read (${problem.code}).`;
  }
}

async function checkInContainer(request: ExportRequest, options: ContainerExportOptions): Promise<string | null> {
  const { manifest } = request;
  const cameraPaths = manifest.scenes.flatMap((scene) => (scene.presenter === undefined ? [] : [scene.presenter.path]));
  const files = await findFiles(request.jobFolder, cameraPaths);
  // The files that only the video needs are counted too: too many of them is known before it starts.
  const tooLarge = sizeProblem(await findFiles(request.jobFolder, pathsOf(manifest)));
  if (tooLarge !== null) {
    return tooLarge.message;
  }
  const answered = await ask('check', request, files, options.timeoutMs ?? CHECK_TIMEOUT_MS, options);
  if ('failure' in answered) {
    return answered.failure.message;
  }
  switch (answered.header.status) {
    case 'usable':
      return null;
    case 'unusable':
      return answered.header.message;
    default:
      return WRONG_ANSWER.message;
  }
}

async function exportAndKeep(request: ExportRequest, options: ContainerExportOptions): Promise<ExportResult> {
  const startedAt = performance.now();
  await removeLeftoverPartialFiles(request.jobFolder, request.outputFileName);
  const files = await findFiles(request.jobFolder, pathsOf(request.manifest));
  const tooLarge = sizeProblem(files);
  if (tooLarge !== null) {
    return tooLarge;
  }

  const answered = await ask('export', request, files, options.timeoutMs ?? containerTimeoutMs(request.manifest.total_frames), options);
  if ('failure' in answered) {
    return answered.failure;
  }
  const { header, body: video } = answered;
  if (header.status === 'failed') {
    return header;
  }
  if (header.status !== 'exported') {
    return WRONG_ANSWER;
  }
  const problem = describeAnswerProblem(header, video, request);
  if (problem !== null) {
    return { status: 'failed', code: 'output_check_failed', message: problem };
  }

  const videoPath = join(request.jobFolder, request.outputFileName);
  const partialPath = join(request.jobFolder, partialFileName(request.outputFileName));
  try {
    await writeFile(partialPath, video);
    await rename(partialPath, videoPath);
  } finally {
    await rm(partialPath, { force: true }).catch(() => undefined);
  }
  const { build, probe, audioProbe } = header;
  const wallClockMs = performance.now() - startedAt;
  return { status: 'exported', videoPath, encoder: request.encoder, build, probe, ...(audioProbe === undefined ? {} : { audioProbe }), fileSizeBytes: video.length, wallClockMs };
}

function containerTimeoutMs(totalFrames: number): number {
  return exportTimeoutMs(totalFrames) + 2 * probeTimeoutMs(totalFrames) + TRANSFER_TIME_MS;
}

function pathsOf(manifest: RenderManifest): string[] {
  const pictures = inputPictures(manifest).map((picture) => picture.path);
  const clipsAndFaces = manifest.scenes.flatMap((scene) => [scene.audio?.path, scene.presenter?.path]).filter((path) => path !== undefined);
  return [...pictures, ...clipsAndFaces];
}

// Each file once, by its real place. One that is missing, or that leads out of the job folder, is
// not sent, and the export in the container then says that it is missing.
async function findFiles(jobFolder: string, paths: readonly string[]): Promise<JobFile[]> {
  const realJobFolder = await realpath(jobFolder);
  const files: JobFile[] = [];
  for (const path of new Set(paths)) {
    const resolved = placeInFolder(realJobFolder, path) === null ? 'outside' : await resolveJobFile(realJobFolder, path);
    if (typeof resolved === 'object') {
      files.push({ path, realPath: resolved.path, size: (await stat(resolved.path)).size });
    }
  }
  return files;
}

function sizeProblem(files: readonly JobFile[]): ExportFailure | null {
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes <= MAX_JOB_FILES_BYTES) {
    return null;
  }
  return exportFailure('files_too_large', `The pictures, sounds and camera videos are ${Math.ceil(totalBytes / MEGABYTE)} MB together, and at most ${MAX_JOB_FILES_BYTES / MEGABYTE} MB can be used.`);
}

async function* messagePieces(header: VideoRequest, files: readonly JobFile[]): AsyncGenerator<Uint8Array> {
  yield encodeMessage(header, []);
  for (const file of files) {
    if (file.size === 0) {
      continue;
    }
    let sentBytes = 0;
    // Never more than was announced, also when the file grows meanwhile.
    for await (const piece of createReadStream(file.realPath, { end: file.size - 1 })) {
      sentBytes += (piece as Buffer).length;
      yield piece as Buffer;
    }
    if (sentBytes !== file.size) {
      throw new FileChanged();
    }
  }
}

class FileChanged extends Error {}

const FILE_CHANGED = exportFailure('container_failed', 'A file of the video changed while it was being read; try again.');
const WRONG_ANSWER = exportFailure('container_failed', 'The container that makes the video gave an answer that failed its checks.');

type Answered = { header: VideoAnswer; body: Uint8Array } | { failure: ExportFailure };

async function ask(task: VideoRequest['task'], request: ExportRequest, files: readonly JobFile[], timeoutMs: number, options: ContainerExportOptions): Promise<Answered> {
  const { manifest, size, encoder } = request;
  const header: VideoRequest = { task, manifest, size, encoder, files: files.map(({ path, size: fileSize }) => ({ path, size: fileSize })) };
  let run: ContainerRun;
  try {
    run = await runInContainer({
      docker: options.docker ?? 'docker',
      image: options.image || DEFAULT_READER_IMAGE,
      command: VIDEO_COMMAND,
      input: messagePieces(header, files),
      timeoutMs,
      maxOutputBytes: MAX_VIDEO_BYTES,
      maxProcesses: MAX_PROCESSES,
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof FileChanged) {
      return { failure: FILE_CHANGED };
    }
    throw error;
  }
  if (run.outcome !== 'finished') {
    return { failure: containerFailure(run, timeoutMs) };
  }
  try {
    const message = decodeMessage(run.output);
    return { header: VideoAnswerSchema.parse(message.header), body: message.body };
  } catch {
    // The reason can hold text that the container chose.
    return { failure: WRONG_ANSWER };
  }
}

function containerFailure(run: Exclude<ContainerRun, { outcome: 'finished' }>, timeoutMs: number): ExportFailure {
  switch (run.outcome) {
    case 'docker_missing':
      return exportFailure('container_failed', 'Docker was not found, and this video is only made inside a container.');
    case 'timed_out':
      return exportFailure('ffmpeg_timed_out', `The video was not finished within ${Math.round(timeoutMs / 1000)} seconds and was stopped.`);
    case 'interrupted':
      return exportFailure('interrupted', 'The export was interrupted.');
    case 'output_too_large':
      return exportFailure('files_too_large', `The video is larger than ${MAX_VIDEO_BYTES / MEGABYTE} MB, which is the most that is kept.`);
    case 'failed':
      return exportFailure('container_failed', `The container that makes the video stopped (exit code ${run.exitCode ?? 'none'}): ${shortReason(run.stderr)}.`);
  }
}

// What the container says about its video has to fit the manifest, and the bytes have to begin like
// an MP4 file. The video is not decoded here: that would let it attack this computer's FFmpeg.
function describeAnswerProblem(answer: Extract<VideoAnswer, { status: 'exported' }>, video: Uint8Array, { manifest, size }: ExportRequest): string | null {
  if (Buffer.from(video.subarray(4, 8)).toString('latin1') !== 'ftyp') {
    return 'The container gave something that is no MP4 video, so it was not kept.';
  }
  const track = manifest.audio_track;
  if ((answer.audioProbe === undefined) !== (track === undefined)) {
    return 'The exported video has sound where the manifest asks for none, or none where it asks for sound, so it was not kept.';
  }
  const mismatch = describeMismatch(answer.probe, manifest, size);
  if (mismatch !== null || answer.audioProbe === undefined || track === undefined) {
    return mismatch;
  }
  return describeAudioMismatch(answer.audioProbe, track, manifest.total_frames);
}
