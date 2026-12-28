// The `app` command: starts the web app, a list of the user's videos that opens each one in the
// script editor, on this computer only, and keeps it going until Ctrl-C. The app is in
// apps/web/server and apps/web/client; see docs/web-app.md.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { TRACING_ENVIRONMENT_VARIABLES } from '../../orchestrator/director/director-graph.ts';
import { createFolderProjects } from '../../web/server/folder-projects.ts';
import { ProjectStoreProblem } from '../../web/server/project-store.ts';
import type { ProjectStore } from '../../web/server/project-store.ts';
import type { RunCommand } from '../../web/server/make-video.ts';
import { LOCAL_PRINCIPAL, startWebApp } from '../../web/server/web-app.ts';
import type { ScriptServerStart } from '../../script-editor/server.ts';
import type { SignInWay } from './app-accounts.ts';
import type { CliIo } from './cli.ts';
import type { PlanEnvironment } from './plan-command.ts';
import { fileSystemError } from './plan-files.ts';
import { firstSignal, readPort } from './script-command.ts';

export const APP_USAGE_LINE = 'Usage: npm run cli -- app [<videos folder>] [--port <n>] [--sign-in | --pretend-sign-in]';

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
  // Null for the app without accounts, for the person at this computer.
  signIn: SignInWay | null;
}

// argv is what follows 'app'. Null for bad usage.
export function parseAppArguments(argv: string[]): AppArguments | null {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { port: { type: 'string' }, 'sign-in': { type: 'boolean' }, 'pretend-sign-in': { type: 'boolean' } } });
  } catch {
    return null;
  }
  const videosFolder = parsed.positionals[0] ?? join(homedir(), DEFAULT_FOLDER_NAME);
  const port = readPort(parsed.values.port ?? String(DEFAULT_PORT));
  const { 'sign-in': isReal = false, 'pretend-sign-in': isPretend = false } = parsed.values;
  // A blank folder is often a shell variable that is not set.
  if ((isReal && isPretend) || parsed.positionals.length > 1 || videosFolder.trim() === '' || port === null) {
    return null;
  }
  return { videosFolder: resolve(videosFolder), isNamed: parsed.positionals.length === 1, port, signIn: isReal ? 'real' : isPretend ? 'pretend' : null };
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

// What both ways to start the app have in common.
function sharedOptions(io: CliIo, environment: PlanEnvironment, runCli: RunCli) {
  const newVideoEnvironment = environmentForNewVideos(environment.env);
  return {
    runCommand: ((commandArguments, commandIo) => runCli(commandArguments, commandIo, newVideoEnvironment)) satisfies RunCommand,
    links: { fetch: environment.fetch },
    terminal: io,
    hasSay: process.platform === 'darwin',
  };
}

async function startForThisComputer(args: AppArguments, io: CliIo, environment: PlanEnvironment, runCli: RunCli): Promise<ScriptServerStart> {
  const store = await openVideosFolder(args);
  if ('problem' in store) {
    return { status: 'failed', messages: [store.problem] };
  }
  return startWebApp({
    ...sharedOptions(io, environment, runCli),
    store,
    port: args.port,
    // Only a story that the person paid for uses these; see story-step.ts.
    story: { env: environment.env, fetch: environment.fetch },
    // As for the script command: the voice's key and nothing else of the environment.
    voice: { elevenLabsApiKey: environment.env.ELEVENLABS_API_KEY, fetch: environment.fetch },
  });
}

// No key goes in, also when the environment holds one: anyone can make an account, and nothing says
// yet who may spend the owner's money.
async function startWithAccounts({ videosFolder, port }: AppArguments, way: SignInWay, io: CliIo, environment: PlanEnvironment, runCli: RunCli): Promise<ScriptServerStart> {
  const withoutNetwork: typeof fetch = async () => {
    throw new Error('The app with accounts sends nothing that is paid for.');
  };
  // Loaded only now, because it brings the database's driver along.
  const { startAppWithAccounts } = await import('./app-accounts.ts');
  return startAppWithAccounts({
    ...sharedOptions(io, environment, runCli),
    way,
    env: environment.env,
    videosFolder,
    port,
    story: { env: {}, fetch: withoutNetwork },
    voice: { elevenLabsApiKey: undefined, fetch: withoutNetwork },
  });
}

export async function runAppCommand(argv: string[], io: CliIo, environment: PlanEnvironment, runCli: RunCli): Promise<number> {
  const args = parseAppArguments(argv);
  if (args === null) {
    io.stderr.write(`${APP_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  const started = await (args.signIn === null ? startForThisComputer(args, io, environment, runCli) : startWithAccounts(args, args.signIn, io, environment, runCli));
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
