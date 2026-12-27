// The `on` command: starts the loop in the background, shows how it goes until the page runs, and
// then says where everything is. The loop does not depend on this process or its terminal.
import { spawn } from 'node:child_process';
import { closeSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { printableLine, printableSentence } from '../../packages/contracts/src/printable-text.ts';
import { parseTryArguments } from '../try-loop/arguments.ts';
import { dockerEnvironment } from '../try-loop/environment.ts';
import { lookAtLoop } from '../try-loop/loop-lock.ts';
import type { LoopStatus, ServiceState } from '../try-loop/loop-lock.ts';
import { DEFAULT_VIDEOS_FOLDER, findMissingFile, isFolder } from '../try-loop/page-command.ts';
import { killRunningGroups } from '../try-loop/run-program.ts';
import { shellWord } from '../try-loop/shell-word.ts';
import { openTriedCopy } from '../try-loop/tried-copy.ts';
import { failed, findGitProblem, NOT_UNDERSTOOD } from '../try-loop/try-command.ts';
import type { CommandEnd, LoopRequest } from '../try-loop/try-command.ts';
import { LogFollower, openNewLog, shownLogPath } from './log-file.ts';
import type { LocalSettings } from './settings.ts';
import { describeSignIn } from './sign-in.ts';
import { answers, ServiceStarter } from './start-services.ts';

const USAGE_LINE = 'Usage: npm run on -- [<videos folder>] [--branch <name>] [--port <n>]';
const LOOK_EVERY_MS = 200;

type PageOutcome = LoopStatus['page'] | 'ended';

// The background loop, as this command sees it.
interface Watched {
  stateFolder: string;
  follower: LogFollower;
  // True when the process this command started is gone.
  hasEnded: () => boolean;
}

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

// Runs the command and ends the process.
export async function runOnCommand(argv: string[], settings: LocalSettings): Promise<void> {
  // Ends a Docker command of this process, never the loop.
  process.on('exit', killRunningGroups);
  const end = await turnOn(argv, settings).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    return failed(printableSentence(`something unexpected went wrong: ${message}`));
  });
  if (end.reason !== '') {
    say(`Stopped: ${end.reason}`);
  }
  process.exit(end.exitCode);
}

const DONE: CommandEnd = { reason: '', exitCode: 0 };

async function turnOn(argv: string[], settings: LocalSettings): Promise<CommandEnd> {
  const request = await readRequest(argv);
  if ('reason' in request) {
    return request;
  }
  const noGit = await findGitProblem(settings.checkoutRoot);
  if (noGit !== null) {
    return failed(noGit);
  }
  const opened = await openTriedCopy(settings.checkoutRoot);
  if (!opened.ok) {
    return failed(opened.problem);
  }
  const { stateFolder } = opened.copy;

  const before = lookAtLoop(stateFolder);
  if (before.isOn) {
    return await showWhatIsOn(argv, before.status, stateFolder, settings);
  }
  const watched = startLoop(request, stateFolder, settings);
  const page = await waitForPage(watched, settings.pageWaitMs);
  if (page === 'ended' || page === 'ending') {
    return failed('nothing was turned on; the lines above say why.');
  }
  const services = await waitForServices(watched, settings.servicesWaitMs);
  await printSummary({ page, port: request.port, services, isInBackground: true }, settings);
  return page === 'not running' ? { reason: '', exitCode: 1 } : DONE;
}

async function readRequest(argv: string[]): Promise<LoopRequest | CommandEnd> {
  // npm sets INIT_CWD to the folder the user typed the command in.
  const args = parseTryArguments(argv, process.env.INIT_CWD ?? process.cwd());
  if (args === null) {
    process.stderr.write(`${USAGE_LINE}\n`);
    return NOT_UNDERSTOOD;
  }
  const { folder, branches, port } = args;
  if (folder !== null) {
    if (!(await isFolder(folder))) {
      return failed(`there is no folder ${printableLine(folder, { maxLength: 300 })}. Make it, or name the folder that holds your videos.`);
    }
    if ((await findMissingFile(folder)) === null) {
      return failed(`${printableLine(folder, { maxLength: 300 })} is a single video. Name the folder that holds your videos: npm run on -- ${shellWord(dirname(folder))}`);
    }
  }
  return { videos: { videosFolder: folder ?? DEFAULT_VIDEOS_FOLDER, jobFolder: null }, branches, port };
}

function startLoop(request: LoopRequest, stateFolder: string, settings: LocalSettings): Watched {
  hearSignals('The page goes on in the background. To end it: npm run off');
  const log = openNewLog(settings.logPath);
  const args = ['--disable-warning=ExperimentalWarning', ...settings.background, JSON.stringify(request)];
  const child = spawn(process.execPath, args, {
    cwd: settings.checkoutRoot,
    env: backgroundEnvironment(process.env),
    stdio: ['ignore', log, log],
    // A session of its own: neither Ctrl-C nor closing the terminal reaches it.
    detached: true,
  });
  closeSync(log);
  let hasEnded = false;
  child.once('exit', () => (hasEnded = true));
  child.once('error', () => (hasEnded = true));
  // This process does not wait for it to end.
  child.unref();
  return { stateFolder, follower: new LogFollower(settings.logPath, 'start'), hasEnded: () => hasEnded };
}

// The loop runs for days, so it does not keep the keys of this terminal either.
function backgroundEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Tells which npm to install with.
  const npm = env.npm_execpath === undefined ? {} : { npm_execpath: env.npm_execpath };
  return { ...dockerEnvironment(env), ...npm };
}

function hearSignals(lastLine: string): void {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      say(lastLine);
      process.exit(0);
    });
  }
}

// Shows the log until the page runs, has failed, or the time is over (then 'starting').
async function waitForPage({ stateFolder, follower, hasEnded }: Watched, limitMs: number): Promise<PageOutcome> {
  const giveUpAt = performance.now() + limitMs;
  while (performance.now() < giveUpAt) {
    // Asked before the log is read, so that what was said until then is shown.
    const isOver = hasEnded();
    const loop = lookAtLoop(stateFolder);
    follower.showNew();
    if (isOver) {
      return 'ended';
    }
    if (loop.isOn && loop.status !== null && loop.status.page !== 'starting') {
      return loop.status.page;
    }
    await wait(LOOK_EVERY_MS);
  }
  return 'starting';
}

async function waitForServices({ stateFolder, follower }: Watched, limitMs: number): Promise<ServiceState[]> {
  const giveUpAt = performance.now() + limitMs;
  let hasSaidWaiting = false;
  while (true) {
    const loop = lookAtLoop(stateFolder);
    follower.showNew();
    const services = (loop.isOn && loop.status?.services) || [];
    const starting = services.filter((service) => service.state === 'starting').map((service) => service.name);
    if (starting.length === 0 || performance.now() >= giveUpAt) {
      return services;
    }
    if (!hasSaidWaiting) {
      hasSaidWaiting = true;
      say(`Waiting a little for ${starting.join(', ')}. Ctrl-C ends only the waiting.`);
    }
    await wait(LOOK_EVERY_MS);
  }
}

async function showWhatIsOn(argv: string[], status: LoopStatus | null, stateFolder: string, settings: LocalSettings): Promise<CommandEnd> {
  if (status === null) {
    return failed('a page is on that an older version of these commands started. End it in its Terminal window with Ctrl-C, then type npm run on again.');
  }
  if (status.page === 'ending') {
    return failed('the page is just ending. When npm run off has finished, type npm run on again.');
  }
  hearSignals('What was on stays on. To end it: npm run off');
  say(status.isInBackground ? 'It is already on, in the background.' : 'The page is already on, in another Terminal window (npm run try).');
  if (argv.length > 0) {
    say('It stays as it was started. For another folder, branch or port, type npm run off first.');
  }

  const watched = { stateFolder, follower: new LogFollower(settings.logPath, 'end'), hasEnded: () => !lookAtLoop(stateFolder).isOn };
  const page = await waitForPage(watched, settings.pageWaitMs);
  if (page === 'ended' || page === 'ending') {
    return failed('the page has just ended. Type npm run on to start it again.');
  }
  const services = await bringServicesUp(watched, settings);
  await printSummary({ page, port: status.port, services, isInBackground: status.isInBackground }, settings);
  return page === 'not running' ? { reason: '', exitCode: 1 } : DONE;
}

// For a loop that was on before. Its services may have failed, for example because Docker was
// closed, and `npm run try` starts none. Then this process starts them.
async function bringServicesUp(watched: Watched, settings: LocalSettings): Promise<ServiceState[]> {
  const known = await waitForServices(watched, settings.servicesWaitMs);
  if (known.some((service) => service.state === 'starting')) {
    return known;
  }
  const never = new AbortController().signal;
  const haveAnswered = known.length > 0 && known.every((service) => service.state === 'answers');
  const stillAnswer = await Promise.all(settings.services.map((service) => answers(service.address, never)));
  if (haveAnswered && stillAnswer.every(Boolean)) {
    return known;
  }
  let states: ServiceState[] = [];
  await new ServiceStarter(settings).start(say, never, (changed) => (states = changed));
  return states;
}

interface Summary {
  page: PageOutcome;
  port: number;
  services: ServiceState[];
  isInBackground: boolean;
}

async function printSummary({ page, port, services, isInBackground }: Summary, settings: LocalSettings): Promise<void> {
  const log = shownLogPath(settings.logPath);
  const address = `http://127.0.0.1:${port}/`;
  const whereToLook = isInBackground ? `tail -f ${log}` : 'its Terminal window';
  say('');
  if (page === 'running') {
    say(`The page is on: ${address}`);
  } else if (page === 'starting') {
    say(`The page is still starting; it will be at ${address}. To watch it: ${whereToLook}`);
  } else {
    say(`The page is NOT running. The reason is ${isInBackground ? `in ${log}` : 'in its Terminal window'}. New versions are still looked for.`);
  }

  for (const service of settings.services) {
    const now = services.find((state) => state.name === service.name);
    if (now === undefined || now.state === 'problem') {
      say(now?.line ?? `${service.name} is not started.`);
      continue;
    }
    say(now.state === 'answers' ? `${service.name} is on: ${service.address}` : `${service.name} is still starting; it will be at ${service.address}`);
    const signIn = await describeSignIn(settings.checkoutRoot, service);
    signIn.forEach((line) => say(`  ${line}`));
  }

  say(isInBackground ? 'You can close this window. To turn everything off: npm run off' : 'To turn everything off: npm run off');
  if (isInBackground) {
    say(`To watch new versions arrive: tail -f ${log} (Ctrl-C ends only the watching)`);
  }
}
