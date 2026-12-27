// The camera files of an export, checked before FFmpeg reads them. The manifest pins what each
// one holds; a file that holds something else would show the wrong part of the picture, or run
// at the wrong speed, without any error.
import { realpath } from 'node:fs/promises';
import { LONG_TEXT, quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { RenderManifest, ScenePresenter } from '../../../packages/contracts/src/render-manifest.ts';
import { exportFailure } from './ffmpeg-tools.ts';
import type { ExportFailure, FfmpegTools } from './ffmpeg-tools.ts';
import { resolveJobFile } from './job-files.ts';
import { runNativeProgram } from './native-program.ts';

const PROBE_TIMEOUT_MS = 10_000;

interface CameraStream {
  codec_name?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  r_frame_rate?: string;
}

// The picture stream as the file's header describes it, or null when there is none to read.
async function readCameraStream(path: string, tools: FfmpegTools, signal: AbortSignal | undefined): Promise<CameraStream | null> {
  const entries = 'stream=codec_name,width,height,pix_fmt,r_frame_rate';
  const args = ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', '-select_streams', 'v:0', '-show_entries', entries, '-of', 'json', `file:${path}`];
  const run = await runNativeProgram(tools.ffprobe, args, { timeoutMs: PROBE_TIMEOUT_MS, signal });
  if (run.outcome !== 'finished') {
    return null;
  }
  try {
    const printed = JSON.parse(run.stdout) as { streams?: CameraStream[] };
    return printed.streams?.[0] ?? null;
  } catch {
    return null;
  }
}

// What is wrong with the file, or null when it holds what the manifest says.
function describeProblem(stream: CameraStream | null, presenter: ScenePresenter): string | null {
  if (stream === null) {
    return 'cannot be read as an MP4 video';
  }
  // yuvj420p is the same layout with full-range colours; the graph converts it.
  const hasUsablePixels = stream.pix_fmt === 'yuv420p' || stream.pix_fmt === 'yuvj420p';
  if (stream.codec_name !== 'h264' || !hasUsablePixels || stream.r_frame_rate !== '30/1') {
    return 'is not H.264 video in yuv420p at 30 pictures a second';
  }
  if (stream.width !== presenter.width_px || stream.height !== presenter.height_px) {
    return `is ${stream.width} x ${stream.height} pixels, where the manifest says ${presenter.width_px} x ${presenter.height_px}`;
  }
  return null;
}

// The real paths of the camera files, in scene order (the order the lowering uses).
export async function resolvePresenters(
  jobFolder: string,
  manifest: RenderManifest,
  tools: FfmpegTools,
  signal: AbortSignal | undefined,
): Promise<{ paths: string[] } | ExportFailure> {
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
      return exportFailure('presenter_missing', `${fileName} is missing from the job folder.`);
    }
    if (resolved === 'outside') {
      return exportFailure('presenter_outside_job_folder', `${fileName} leads outside the job folder; refusing to read it.`);
    }
    const problem = describeProblem(await readCameraStream(resolved.path, tools, signal), presenter);
    if (problem !== null) {
      return exportFailure('presenter_unusable', `${fileName} ${problem}; record the scene again.`);
    }
    paths.push(resolved.path);
  }
  return { paths };
}
