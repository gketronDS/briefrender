// The `app` command: starts the web app, a list of the user's videos that opens each one in the
// script editor, on this computer only, and keeps it going until Ctrl-C. The app is in
// apps/web/server and apps/web/client; see docs/web-app.md.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { codeVersion } from '../../orchestrator/gateway/code-version.ts';
import { createFolderProjects } from '../../web/server/folder-projects.ts';
import type { FirstVideoAdvice } from '../../web/server/list-types.ts';
import { ProjectStoreProblem } from '../../web/server/project-store.ts';
import type { ProjectStore } from '../../web/server/project-store.ts';
import { shellWord } from '../../web/server/shell-word.ts';
import { LOCAL_PRINCIPAL, startWebApp } from '../../web/server/web-app.ts';
import type { CliIo } from './cli.ts';
import type { PlanEnvironment } from './plan-command.ts';
import { fileSystemError } from './plan-files.ts';
import { firstSignal, readPort } from './script-command.ts';

export const APP_USAGE_LINE = 'Usage: npm run cli -- app [<videos folder>] [--port <n>]';

const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// Next to the script editor's 4180, so that both can run.
const DEFAULT_PORT = 4181;
const DEFAULT_FOLDER_NAME = 'briefrender-videos';
const SAMPLE_BRIEF = 'apps/media-executor/src/brief-deck/samples/week-of-pull-requests.brief.json';

interface AppArguments {
  videosFolder: string;
  // Whether the person named the folder. The default one need not be there yet.
  isNamed: boolean;
  port: number;
}

// argv is what follows 'app'. Null for bad usage.
export function parseAppArguments(argv: string[]): AppArguments | null {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { port: { type: 'string' } } });
  } catch {
    return null;
  }
  const videosFolder = parsed.positionals[0] ?? join(homedir(), DEFAULT_FOLDER_NAME);
  const port = readPort(parsed.values.port ?? String(DEFAULT_PORT));
  // A blank folder is often a shell variable that is not set.
  if (parsed.positionals.length > 1 || videosFolder.trim() === '' || port === null) {
    return null;
  }
  return { videosFolder: resolve(videosFolder), isNamed: parsed.positionals.length === 1, port };
}

export function firstVideoAdvice(videosFolder: string): FirstVideoAdvice {
  const folder = shellWord(join(videosFolder, 'first-video'));
  return {
    sentence: `There is no video in ${printableSentence(videosFolder)} yet. These two commands make a free one from a sample brief; run them in the folder of briefrender, then reload this page.`,
    commands: [`npm run cli -- brief ${SAMPLE_BRIEF} --out ${folder}`, `npm run cli -- plan ${folder} --stand-in`],
  };
}

async function openVideosFolder({ videosFolder, isNamed }: AppArguments): Promise<ProjectStore | { problem: string }> {
  try {
    const store = await createFolderProjects(videosFolder, { mayBeMissing: !isNamed });
    // Listed once before the page is offered, so that a folder it cannot show is refused here.
    await store.list(LOCAL_PRINCIPAL);
    return store;
  } catch (error) {
    if (fileSystemError(error)?.code === 'ENOENT') {
      return { problem: `There is no folder ${printableSentence(videosFolder)}; make it, or name the folder that holds your videos.` };
    }
    // The file system or the store says what is wrong; anything else is a mistake in this program.
    if (fileSystemError(error) !== null || error instanceof ProjectStoreProblem) {
      return { problem: printableSentence((error as Error).message) };
    }
    throw error;
  }
}

export async function runAppCommand(argv: string[], io: CliIo, environment: PlanEnvironment): Promise<number> {
  const args = parseAppArguments(argv);
  if (args === null) {
    io.stderr.write(`${APP_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  const store = await openVideosFolder(args);
  if ('problem' in store) {
    io.stderr.write(`${store.problem}\n`);
    return EXIT_FAILED;
  }
  // Asked for now, as in the script command: the code that runs does not change any more.
  void codeVersion();
  const started = await startWebApp({
    store,
    firstVideo: firstVideoAdvice(args.videosFolder),
    port: args.port,
    // As for the script command: the voice's key and nothing else of the environment.
    voice: { elevenLabsApiKey: environment.env.ELEVENLABS_API_KEY, fetch: environment.fetch },
    terminal: io,
    // As for the script command, without onInterrupt.
    tracking: { env: environment.env, traceExporter: environment.traceExporter },
    hasSay: process.platform === 'darwin',
  });
  if (started.status === 'failed') {
    io.stderr.write(started.messages.map((message) => `${message}\n`).join(''));
    return EXIT_FAILED;
  }

  // Listened for until everything has ended, for the reason given in script-command.ts.
  const { heard, stopListening } = firstSignal(environment.onInterrupt);
  try {
    io.stdout.write(`Your videos: open ${started.server.address} in your browser. Press Ctrl-C here to end it.\n`);
    const signal = await heard;
    io.stdout.write('Ending the app; work that has begun is finished first.\n');
    return await started.server.close(signal);
  } finally {
    stopListening();
  }
}
