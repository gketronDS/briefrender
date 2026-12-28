// The `app` command: starts the web app, a list of the user's videos that opens each one in the
// script editor, on this computer only, and keeps it going until Ctrl-C. The app is in
// apps/web/server and apps/web/client; see docs/web-app.md.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { codeVersion } from '../../orchestrator/gateway/code-version.ts';
import { TRACING_ENVIRONMENT_VARIABLES } from '../../orchestrator/director/director-graph.ts';
import { findIsolationProblem } from '../../media-executor/src/isolation/isolation-problem.ts';
import { createFolderProjects } from '../../web/server/folder-projects.ts';
import { ProjectStoreProblem } from '../../web/server/project-store.ts';
import type { ProjectStore } from '../../web/server/project-store.ts';
import { LOCAL_PRINCIPAL, startWebApp } from '../../web/server/web-app.ts';
import type { CliIo } from './cli.ts';
import type { PlanEnvironment } from './plan-command.ts';
import { fileSystemError } from './plan-files.ts';
import { firstSignal, readPort } from './script-command.ts';

export const APP_USAGE_LINE = 'Usage: npm run cli -- app [<videos folder>] [--port <n>] [--isolated]';

const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// Next to the script editor's 4180, so that both can run.
const DEFAULT_PORT = 4181;
const DEFAULT_FOLDER_NAME = 'briefrender-videos';

interface AppArguments {
  videosFolder: string;
  // Whether the person named the folder. The default one need not be there yet.
  isNamed: boolean;
  port: number;
  // Open files and links, and make videos, only inside a container; see docs/untrusted-files.md.
  isolated: boolean;
}

// argv is what follows 'app'. Null for bad usage.
export function parseAppArguments(argv: string[]): AppArguments | null {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { port: { type: 'string' }, isolated: { type: 'boolean' } } });
  } catch {
    return null;
  }
  const videosFolder = parsed.positionals[0] ?? join(homedir(), DEFAULT_FOLDER_NAME);
  const port = readPort(parsed.values.port ?? String(DEFAULT_PORT));
  // A blank folder is often a shell variable that is not set.
  if (parsed.positionals.length > 1 || videosFolder.trim() === '' || port === null) {
    return null;
  }
  return { videosFolder: resolve(videosFolder), isNamed: parsed.positionals.length === 1, port, isolated: parsed.values.isolated === true };
}

// cli.ts hands in its runCli, because it imports this file.
export type RunCli = (argv: string[], io: CliIo, environment: PlanEnvironment) => Promise<number>;

// What a command gets that makes a new video: no network and no key. LangSmith's variables are the
// exception: a library reads them from this process whatever is passed here, and would send the
// deck's text. With them `plan` sees that they are set, and refuses.
export function environmentForNewVideos(env: PlanEnvironment['env']): PlanEnvironment {
  return {
    env: Object.fromEntries(TRACING_ENVIRONMENT_VARIABLES.map((name) => [name, env[name]])),
    fetch: async () => {
      throw new Error('A new video is made without the network.');
    },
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

export async function runAppCommand(argv: string[], io: CliIo, environment: PlanEnvironment, runCli: RunCli): Promise<number> {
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
  const isolation = args.isolated ? { image: environment.env.BRIEFRENDER_READER_IMAGE } : undefined;
  // Asked once here, so that whoever starts the app hears of it and not the first person to use it.
  const isolationProblem = isolation === undefined ? null : await findIsolationProblem(isolation);
  if (isolationProblem !== null) {
    io.stderr.write(`${printableSentence(isolationProblem)}\n`);
    return EXIT_FAILED;
  }
  // Asked for now, as in the script command: the code that runs does not change any more.
  void codeVersion();
  const newVideoEnvironment = environmentForNewVideos(environment.env);
  const started = await startWebApp({
    store,
    runCommand: (commandArguments, commandIo) => runCli(commandArguments, commandIo, newVideoEnvironment),
    links: { fetch: environment.fetch, isolation },
    video: { isolation },
    port: args.port,
    // Only a story that the person paid for uses these; see story-step.ts.
    story: { env: environment.env, fetch: environment.fetch },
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
