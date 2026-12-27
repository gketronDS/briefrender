// The camera files of an export, checked before FFmpeg reads them. The manifest pins what each
// one holds; a file that holds something else would show the wrong part of the picture, or run
// at the wrong speed, without any error.
import { realpath } from 'node:fs/promises';
import { LONG_TEXT, quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { RenderManifest, ScenePresenter } from '../../../packages/contracts/src/render-manifest.ts';
import { presenterPictureCount } from '../../../packages/render/src/frame-at.ts';
import { FFPROBE_MISSING } from './ffmpeg-tools.ts';
import type { FfmpegTools } from './ffmpeg-tools.ts';
import { resolveJobFile } from './job-files.ts';
import { runNativeProgram } from './native-program.ts';

const PROBE_TIMEOUT_MS = 10_000;

export interface PresenterProblem {
  code: 'presenter_missing' | 'presenter_outside_job_folder' | 'presenter_unusable' | 'ffprobe_missing';
  sentence: string;
}

interface CameraStream {
  codec_name?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  // How many pictures the header lists. ffprobe writes it as text.
  nb_frames?: string;
  color_space?: string;
}

// The picture stream as the file's header describes it, or null when there is none to read.
// 'no_ffprobe' and 'unknown' say nothing about the file: ffprobe itself did not do its work.
async function readCameraStream(path: string, tools: FfmpegTools, signal: AbortSignal | undefined): Promise<CameraStream | null | 'no_ffprobe' | 'unknown'> {
  const entries = 'stream=codec_name,width,height,pix_fmt,r_frame_rate,avg_frame_rate,nb_frames,color_space';
  const args = ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', '-select_streams', 'v:0', '-show_entries', entries, '-of', 'json', `file:${path}`];
  const run = await runNativeProgram(tools.ffprobe, args, { timeoutMs: PROBE_TIMEOUT_MS, signal });
  if (run.outcome === 'missing') {
    return 'no_ffprobe';
  }
  if (run.outcome !== 'finished') {
    return run.outcome === 'exited' ? null : 'unknown';
  }
  try {
    const printed = JSON.parse(run.stdout) as { streams?: CameraStream[] };
    return printed.streams?.[0] ?? null;
  } catch {
    return null;
  }
}

// The export numbers the pictures as they come, so after a missing one every picture would be
// shown too early. ffprobe still gives r_frame_rate 30/1 for such a file (it is the finest step
// between two pictures), but the average is then lower.
function hasConstantRate(stream: CameraStream): boolean {
  return stream.r_frame_rate === '30/1' && stream.avg_frame_rate === '30/1';
}

// What is wrong with the file, or null when it holds what the manifest says.
function describeProblem(stream: CameraStream | null, presenter: ScenePresenter, fps: number): string | null {
  if (stream === null) {
    return 'cannot be read as an MP4 video';
  }
  // yuvj420p is the same layout with full-range colours; the graph converts it.
  const hasUsablePixels = stream.pix_fmt === 'yuv420p' || stream.pix_fmt === 'yuvj420p';
  if (stream.codec_name !== 'h264' || !hasUsablePixels || !hasConstantRate(stream)) {
    return 'is not H.264 video in yuv420p at a constant 30 pictures a second';
  }
  if (stream.width !== presenter.width_px || stream.height !== presenter.height_px) {
    return `is ${stream.width} x ${stream.height} pixels, where the manifest says ${presenter.width_px} x ${presenter.height_px}`;
  }
  // The manifest gives the length in whole milliseconds, so rounding may cost one picture.
  const expectedCount = presenterPictureCount(presenter, fps);
  const pictureCount = stream.nb_frames === undefined ? null : Number(stream.nb_frames);
  if (pictureCount === null || Math.abs(pictureCount - expectedCount) > 1) {
    return `holds ${pictureCount ?? 'an unknown number of'} pictures, where the manifest says ${expectedCount}`;
  }
  // FFmpeg would read a file without this tag by the SD rule, and its colours would be wrong.
  if (stream.color_space === undefined || stream.color_space === 'unknown') {
    return 'does not say which colours it uses';
  }
  return null;
}

// The real paths of the camera files, in scene order (the order the lowering uses), or the first
// problem with one of them.
export async function resolvePresenters(
  jobFolder: string,
  manifest: RenderManifest,
  tools: FfmpegTools,
  signal: AbortSignal | undefined,
): Promise<{ paths: string[] } | { problem: PresenterProblem }> {
  const realJobFolder = await realpath(jobFolder);
  const paths: string[] = [];
  for (const scene of manifest.scenes) {
    const presenter = scene.presenter;
    if (presenter === undefined) {
      continue;
    }
    const fileName = `The camera video ${quoted(presenter.path, LONG_TEXT)} for scene ${quoted(scene.id)}`;
    const resolved = await resolveJobFile(realJobFolder, presenter.path);
    if (resolved === 'missing') {
      return { problem: { code: 'presenter_missing', sentence: `${fileName} is missing from the job folder.` } };
    }
    if (resolved === 'outside') {
      return { problem: { code: 'presenter_outside_job_folder', sentence: `${fileName} leads outside the job folder; refusing to read it.` } };
    }
    const stream = await readCameraStream(resolved.path, tools, signal);
    if (stream === 'no_ffprobe') {
      return { problem: { code: 'ffprobe_missing', sentence: FFPROBE_MISSING } };
    }
    if (stream === 'unknown') {
      return { problem: { code: 'presenter_unusable', sentence: `${fileName} could not be checked, because ffprobe did not finish; try again.` } };
    }
    const problem = describeProblem(stream, presenter, manifest.fps);
    if (problem !== null) {
      return { problem: { code: 'presenter_unusable', sentence: `${fileName} ${problem}; record the scene again.` } };
    }
    paths.push(resolved.path);
  }
  return { paths };
}
