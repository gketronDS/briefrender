// The page's button "Prepare MP4 download". It runs the `render` command itself, so the page's file
// is the one that the command makes, and the same videos are refused. Only how it is started,
// stopped and told to the page is decided here.
import { z } from 'zod';
import { DEFAULT_ENCODER_SETTINGS } from '../../packages/render/src/ffmpeg/run-plan.ts';
import type { OutputSizeName } from '../../packages/render/src/ffmpeg/run-plan.ts';
import type { CliIo } from '../cli/src/cli.ts';
import { interruptedExitCode } from '../cli/src/plan-command.ts';
import type { InterruptSignal } from '../cli/src/plan-command.ts';
import { runRenderCommand } from '../cli/src/render-command.ts';
import { checkFfmpeg, DEFAULT_FFMPEG_TOOLS } from '../media-executor/src/ffmpeg-tools.ts';
import type { ExportFailureCode, FfmpegTools } from '../media-executor/src/ffmpeg-tools.ts';
import type { Isolation } from '../media-executor/src/isolation/read-untrusted-file.ts';
import { findOtherPlan, fingerprint, readRequest } from './plan-actions.ts';
import type { PrepareVideoRequest, Refusal, VideoRunView } from './script-types.ts';

const PrepareRequestSchema = z.strictObject({ base_fingerprint: fingerprint, without_sound: z.boolean() });

type OnInterrupt = (listener: (signal: InterruptSignal) => void) => () => void;

export interface VideoExportOptions {
  folder: string;
  // Where the command's own lines also go.
  terminal: CliIo;
  // Hears of Ctrl-C in the terminal.
  onInterrupt: OnInterrupt;
  // Puts a line of the command in the page's words.
  forPage: (line: string) => string;
  reportCrash: (error: unknown) => void;
  // What a test replaces.
  tools?: Partial<FfmpegTools> | undefined;
  size?: OutputSizeName | undefined;
  // Make the video only inside a container (docs/untrusted-files.md).
  isolation?: Isolation | undefined;
}

export interface VideoExport {
  // Checks the request. `run` makes the video and gives the command's exit code; it never throws.
  prepare(body: unknown): Promise<{ run: () => Promise<number> } | Refusal>;
  // False when no video is being made.
  stop(): boolean;
  latestRun(): VideoRunView;
}

// Homebrew's plain ffmpeg has no drawtext, and it does not link ffmpeg@6 into its own folder of
// programs. The command's sentence says what is missing.
const MAC_ADVICE = 'On a Mac with Homebrew: run "brew install ffmpeg@6", then export PATH="$(brew --prefix ffmpeg@6)/bin:$PATH" in the terminal, and start this program again there.';
const INSTALL_PROBLEMS: ReadonlySet<ExportFailureCode> = new Set(['ffmpeg_missing', 'ffprobe_missing', 'encoder_missing', 'filter_missing', 'ffmpeg_too_old']);

export function installAdvice(code: ExportFailureCode, platform: NodeJS.Platform): string[] {
  return platform === 'darwin' && INSTALL_PROBLEMS.has(code) ? [MAC_ADVICE] : [];
}

export function createVideoExport(options: VideoExportOptions): VideoExport {
  const { folder, terminal } = options;
  let latest: VideoRunView = { state: 'none' };
  // Of the run that is going on, or null.
  let running: { startedAt: number; stopping: AbortController } | null = null;

  // `render` removes the earlier video before it starts FFmpeg. Asked here first, a computer
  // without a usable FFmpeg keeps that video. What only sound needs is left for `render` to ask.
  // With a container this computer's FFmpeg is not used, and `render` asks the container in time.
  async function findToolProblem(signal: AbortSignal): Promise<string[]> {
    if (options.isolation !== undefined) {
      return [];
    }
    const tools = { ...DEFAULT_FFMPEG_TOOLS, ...options.tools };
    const checked = await checkFfmpeg(tools, DEFAULT_ENCODER_SETTINGS.encoder, { signal });
    return checked.status === 'ready' ? [] : [checked.message, ...installAdvice(checked.code, process.platform)];
  }

  async function render(request: PrepareVideoRequest, signal: AbortSignal, onInterrupt: OnInterrupt): Promise<{ exitCode: number; lines: string[] }> {
    let problems = '';
    const stderr = {
      write: (text: string) => {
        problems += text;
        terminal.stderr.write(text);
      },
    };
    const toolProblem = await findToolProblem(signal);
    if (signal.aborted) {
      return { exitCode: 1, lines: [] };
    }
    if (toolProblem.length > 0) {
      stderr.write(toolProblem.map((line) => `${line}\n`).join(''));
      return { exitCode: 1, lines: toolProblem };
    }
    const args = [folder, `--size=${options.size ?? '1080p'}`, ...(request.without_sound ? ['--no-voice'] : []), ...(options.isolation === undefined ? [] : ['--isolated'])];
    const exitCode = await runRenderCommand(args, { stdout: terminal.stdout, stderr }, { tools: options.tools, isolation: options.isolation, onInterrupt });
    const lines = problems.split('\n').filter((line) => line !== '');
    return { exitCode, lines: lines.map((line) => options.forPage(line.replace(/^Export failed: /, ''))) };
  }

  async function run(request: PrepareVideoRequest): Promise<number> {
    const stopping = new AbortController();
    running = { startedAt: performance.now(), stopping };
    // The page's Stop is to `render` what Ctrl-C is.
    let heardSignal: InterruptSignal = 'SIGINT';
    const stopListening = options.onInterrupt((signal) => {
      heardSignal = signal;
      stopping.abort();
    });
    // `render` starts to listen only once it writes files, and must then hear of an earlier stop.
    const onInterrupt: OnInterrupt = (listener) => {
      const tell = () => listener(heardSignal);
      if (stopping.signal.aborted) {
        tell();
      } else {
        stopping.signal.addEventListener('abort', tell);
      }
      return () => stopping.signal.removeEventListener('abort', tell);
    };
    try {
      const { exitCode, lines } = await render(request, stopping.signal, onInterrupt);
      // A stop that came after the video was finished changes nothing.
      const isStopped = stopping.signal.aborted && exitCode !== 0;
      latest = { state: 'finished', result: isStopped ? 'stopped' : exitCode === 0 ? 'done' : 'failed', lines: isStopped ? [] : lines };
      return isStopped ? interruptedExitCode(heardSignal) : exitCode;
    } catch (error) {
      options.reportCrash(error);
      latest = { state: 'finished', result: 'failed', lines: ['The video was not made because of an error in this program; the terminal shows it.'] };
      return 1;
    } finally {
      stopListening();
      running = null;
    }
  }

  return {
    prepare: async (body) => {
      const read = readRequest(PrepareRequestSchema, body);
      if ('ok' in read) {
        return read;
      }
      const otherPlan = await findOtherPlan(folder, read.value.base_fingerprint);
      return otherPlan ?? { run: () => run(read.value) };
    },
    stop: () => {
      running?.stopping.abort();
      return running !== null;
    },
    latestRun: () => (running === null ? latest : { state: 'running', seconds: Math.floor((performance.now() - running.startedAt) / 1000) }),
  };
}
