// The `off` command: ends the loop and its page, wherever they run, and then stops the services.
// Their data stays, and Docker itself stays open.
import { setTimeout as wait } from 'node:timers/promises';
import { askLoopToEnd, lookAtLoop } from '../try-loop/loop-lock.ts';
import { killRunningGroups } from '../try-loop/run-program.ts';
import { openTriedCopy } from '../try-loop/tried-copy.ts';
import { findGitProblem } from '../try-loop/try-command.ts';
import { hasNeededFile, lookAtDocker, neededFileMissing, runCompose, typedCompose } from './docker.ts';
import { shownLogPath } from './log-file.ts';
import type { LocalService } from './services.ts';
import type { LocalSettings } from './settings.ts';

const USAGE_LINE = 'Usage: npm run off';
const EXIT_USAGE = 2;
const EXIT_INTERRUPTED = 130;
const LOOK_EVERY_MS = 100;
const SAY_WAITING_AFTER_MS = 2_000;

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

// Runs the command and ends the process.
export async function runOffCommand(argv: string[], settings: LocalSettings): Promise<void> {
  if (argv.length > 0) {
    process.stderr.write(`${USAGE_LINE}\n`);
    process.exit(EXIT_USAGE);
  }
  process.on('exit', killRunningGroups);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      say('Not everything may have ended yet. npm run off goes on with it.');
      process.exit(EXIT_INTERRUPTED);
    });
  }

  const isLoopOff = await endLoop(settings);
  const areServicesOff = await stopServices(settings.checkoutRoot, settings.services);
  process.exit(isLoopOff && areServicesOff ? 0 : 1);
}

// True when no loop runs any more.
async function endLoop(settings: LocalSettings): Promise<boolean> {
  const noGit = await findGitProblem(settings.checkoutRoot);
  const opened = await openTriedCopy(settings.checkoutRoot);
  if (noGit !== null || !opened.ok) {
    const problem = noGit ?? (opened.ok ? '' : opened.problem);
    say(`Whether the page is on cannot be found out: ${problem}`);
    return false;
  }
  const { stateFolder } = opened.copy;

  const asked = askLoopToEnd(stateFolder);
  if (!asked.isOn) {
    say('The page was not on.');
    return true;
  }
  if (asked.status === null) {
    say('A page is on that an older version of these commands started. End it in its Terminal window with Ctrl-C.');
    return false;
  }

  const { processId, isInBackground } = asked.status;
  const isStillOn = () => {
    const now = lookAtLoop(stateFolder);
    return now.isOn && now.status?.processId === processId;
  };
  const reminder = setTimeout(() => say('The page is finishing work that has begun.'), SAY_WAITING_AFTER_MS);
  const giveUpAt = performance.now() + settings.endWaitMs;
  while (isStillOn() && performance.now() < giveUpAt) {
    await wait(LOOK_EVERY_MS);
  }
  clearTimeout(reminder);

  if (isStillOn()) {
    const where = isInBackground ? `with: tail -f ${shownLogPath(settings.logPath)}` : 'in its Terminal window';
    say(`The page is still ending. You can watch it ${where}`);
    return false;
  }
  say(isInBackground ? 'The page has ended, and new versions are no longer looked for.' : 'The page in the other Terminal window has ended (npm run try).');
  return true;
}

// True when all that could run is stopped.
async function stopServices(checkoutRoot: string, services: LocalService[]): Promise<boolean> {
  // A signal ends the whole process, so nothing has to be cut off from here.
  const never = new AbortController().signal;
  const docker = await lookAtDocker(never);
  if (docker !== 'ready') {
    const names = services.map((service) => service.name).join(', ');
    const why = docker === 'not running' ? 'Docker is not running, or you may not use it' : 'Docker is not installed';
    say(`${why}, so there was nothing to stop in it (${names}). A service that was running when Docker ended starts again with it.`);
    return true;
  }

  let isAllStopped = true;
  for (const service of services) {
    // Docker cannot read the compose file without it.
    if (!(await hasNeededFile(checkoutRoot, service))) {
      say(`${service.name} was not started from this folder: ${neededFileMissing(service)}.`);
      continue;
    }
    say(`Stopping ${service.name}. This can take a minute.`);
    if (await runCompose(checkoutRoot, service, ['stop'], never)) {
      say(`${service.name} is stopped. Its data is kept.`);
    } else {
      isAllStopped = false;
      say(`Docker could not stop ${service.name}. To see why, type: ${typedCompose(service, 'stop')}. Look for keys in its output before you send it to anyone.`);
    }
  }
  say('Docker itself is still open.');
  return isAllStopped;
}
