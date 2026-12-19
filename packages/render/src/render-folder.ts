// SPIKE for the first demo; the planned render step replaces it.
//
// Renders a job folder: reads deck.json and plan.json, checks the slide pictures,
// writes each caption line to a text file, runs ONE FFmpeg process, and writes
// video.mp4 (through a temporary name) and captions.vtt. Every failure a user can
// fix comes back as a typed result with one plain sentence.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDeck } from '../../contracts/src/deck.ts';
import { parseVideoPlan } from '../../contracts/src/video-plan.ts';
import { readPngSize } from '../../../apps/media-executor/src/slide-images.ts';
import { FPS } from './camera.ts';
import { buildVtt } from './captions.ts';
import { compileVideo, fitOnCanvas, pictureForScene } from './compile.ts';
import type { PictureSize } from './compile.ts';
import { SUPERSAMPLE, buildFfmpegArgs } from './ffmpeg-args.ts';
import type { CaptionLine, ExportDescription } from './ffmpeg-args.ts';

export const FONT_FILE = fileURLToPath(new URL('../assets/fonts/Inter-SemiBold.otf', import.meta.url));

// Bounds on what one run accepts (D20, short form).
const MAX_SCENES = 200;
const MAX_TOTAL_SECONDS = 30 * 60;

export interface RenderOptions {
  width?: number;
  height?: number;
  ffmpegPath?: string;
}

export type RenderResult =
  | {
      status: 'rendered';
      sceneCount: number;
      totalFrames: number;
      seconds: number;
      encodeMilliseconds: number;
      videoPath: string;
      captionsPath: string;
    }
  | { status: 'failed'; reason: string };

export async function renderFolder(folder: string, options: RenderOptions = {}): Promise<RenderResult> {
  const width = options.width ?? 1920;
  const height = options.height ?? 1080;
  const ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
  const jobFolder = await realpath(resolve(folder)).catch(() => null);
  if (jobFolder === null) {
    return failed(`The folder ${folder} does not exist.`);
  }

  // 1. Read the two documents.
  const deckRead = await readJson(join(jobFolder, 'deck.json'), 'run decompose first');
  if (deckRead.status === 'failed') return deckRead;
  const planRead = await readJson(join(jobFolder, 'plan.json'), 'write the plan first');
  if (planRead.status === 'failed') return planRead;
  const deck = parseDeck(deckRead.value);
  const plan = parseVideoPlan(planRead.value);

  // 2. Check the plan's size and every scene's slide picture before any work.
  if (plan.scenes.length === 0) return failed('The plan has no scenes, so there is nothing to render.');
  if (plan.scenes.length > MAX_SCENES) return failed(`The plan has ${plan.scenes.length} scenes; at most ${MAX_SCENES} are rendered.`);
  const badScene = plan.scenes.find((scene) => !(Number.isFinite(scene.duration) && scene.duration > 0));
  if (badScene !== undefined) return failed(`Scene ${badScene.id} has no usable duration (${badScene.duration}).`);
  const plannedSeconds = plan.scenes.reduce((sum, scene) => sum + scene.duration, 0);
  if (plannedSeconds > MAX_TOTAL_SECONDS) return failed(`The plan lasts ${Math.round(plannedSeconds)} s; at most ${MAX_TOTAL_SECONDS} s are rendered.`);

  const sizes = new Map<string, PictureSize>();
  for (const scene of plan.scenes) {
    const lookup = pictureForScene(deck, scene.source_unit_id);
    if (lookup.status === 'missing') {
      return failed(
        `Scene ${scene.id} has no slide picture for unit ${scene.source_unit_id}; run decompose again without --skip-slide-images.`,
      );
    }
    const checked = await checkPicture(jobFolder, lookup.picturePath);
    if (checked.status === 'failed') return checked;
    sizes.set(lookup.picturePath, checked.size);
  }

  const video = compileVideo(plan, deck, sizes, width, height);

  // 3. Caption lines go to text files in a temporary folder, removed afterwards.
  const workFolder = await mkdtemp(join(tmpdir(), 'briefrender-render-'));
  const videoPath = join(jobFolder, 'video.mp4');
  const temporaryVideoPath = join(jobFolder, `.video.mp4.partial-${process.pid}`);
  try {
    const captionLines = await writeCaptionFiles(workFolder, video.cues);
    const description: ExportDescription = {
      width,
      height,
      fontFile: FONT_FILE,
      scenes: video.scenes.map((scene) => ({
        picturePath: join(jobFolder, scene.picturePath),
        fitOnCanvas: fitOnCanvas(sizes.get(scene.picturePath) as PictureSize, width, height, SUPERSAMPLE),
        frameCount: scene.frameCount,
        segments: scene.segments,
      })),
      captionLines,
      totalFrames: video.totalFrames,
      outputPath: temporaryVideoPath,
    };

    // 4. One FFmpeg run, with a time limit in proportion to the video's length.
    const seconds = video.totalFrames / FPS;
    const timeoutMs = Math.max(120_000, seconds * 20_000);
    const started = Date.now();
    const run = await runProgram(ffmpegPath, buildFfmpegArgs(description), timeoutMs);
    const encodeMilliseconds = Date.now() - started;
    if (run.status === 'missing') {
      return failed('FFmpeg is not installed; install it (for example `brew install ffmpeg` or `sudo apt install ffmpeg`) and try again.');
    }
    if (run.status === 'failed') {
      return failed(`FFmpeg failed: ${run.detail}`);
    }

    // 5. Only a finished video replaces video.mp4.
    await rename(temporaryVideoPath, videoPath);
    const captionsPath = join(jobFolder, 'captions.vtt');
    await writeFile(captionsPath, buildVtt(video.cues), 'utf8');
    return {
      status: 'rendered',
      sceneCount: video.scenes.length,
      totalFrames: video.totalFrames,
      seconds,
      encodeMilliseconds,
      videoPath,
      captionsPath,
    };
  } finally {
    await rm(workFolder, { recursive: true, force: true }).catch(() => undefined);
    await rm(temporaryVideoPath, { force: true }).catch(() => undefined);
  }
}

// One text file per caption line, with no trailing newline (it would draw an empty line).
async function writeCaptionFiles(workFolder: string, cues: ReturnType<typeof compileVideo>['cues']): Promise<CaptionLine[]> {
  const lines: CaptionLine[] = [];
  for (const [cueIndex, cue] of cues.entries()) {
    for (const [lineIndex, text] of cue.lines.entries()) {
      const textFile = join(workFolder, `cue-${cueIndex}-line-${lineIndex}.txt`);
      await writeFile(textFile, text, 'utf8');
      lines.push({ textFile, lineIndex, lineCount: cue.lines.length, startFrame: cue.startFrame, endFrame: cue.endFrame });
    }
  }
  return lines;
}

// A picture path must stay inside the job folder (also after following links) and
// be a PNG whose size can be read.
async function checkPicture(
  jobFolder: string,
  picturePath: string,
): Promise<{ status: 'ok'; size: PictureSize } | { status: 'failed'; reason: string }> {
  const fullPath = await realpath(resolve(jobFolder, picturePath)).catch(() => null);
  if (fullPath === null) {
    return failed(`The slide picture ${picturePath} is missing; run decompose again without --skip-slide-images.`);
  }
  const inside = relative(jobFolder, fullPath);
  if (inside.startsWith('..') || isAbsolute(inside)) {
    return failed(`The slide picture ${picturePath} is outside the folder, so it is not read.`);
  }
  const size = readPngSize(new Uint8Array(await readFile(fullPath)));
  if (size === null) {
    return failed(`The slide picture ${picturePath} is not a PNG.`);
  }
  return { status: 'ok', size };
}

async function readJson(path: string, fix: string): Promise<{ status: 'ok'; value: unknown } | { status: 'failed'; reason: string }> {
  const text = await readFile(path, 'utf8').catch(() => null);
  if (text === null) {
    return failed(`${path} is missing; ${fix}.`);
  }
  try {
    return { status: 'ok', value: JSON.parse(text) };
  } catch {
    return failed(`${path} is not valid JSON.`);
  }
}

type ProgramRun = { status: 'finished' } | { status: 'missing' } | { status: 'failed'; detail: string };

// Argument list only, never a shell; standard input is closed (`-nostdin` too).
function runProgram(program: string, args: string[], timeoutMs: number): Promise<ProgramRun> {
  return new Promise((resolvePromise) => {
    const child = execFile(program, args, { timeout: timeoutMs, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (error, _stdout, stderr) => {
      if (error === null) {
        resolvePromise({ status: 'finished' });
      } else if (error.code === 'ENOENT') {
        resolvePromise({ status: 'missing' });
      } else if (error.killed === true) {
        resolvePromise({ status: 'failed', detail: `it took longer than ${Math.round(timeoutMs / 1000)} s and was stopped` });
      } else {
        resolvePromise({ status: 'failed', detail: stderr.trim().split('\n').slice(-5).join(' | ') || String(error.message) });
      }
    });
    child.stdin?.end();
  });
}

function failed(reason: string): { status: 'failed'; reason: string } {
  return { status: 'failed', reason };
}
