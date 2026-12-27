// `npm run local -- stop`: stops the containers. Their data stays, and Docker itself stays open.
import { killRunningGroups } from '../try-loop/run-program.ts';
import { hasNeededFile, lookAtDocker, neededFileMissing, runCompose, typedCompose } from './docker.ts';
import type { LocalService } from './services.ts';

export interface StopEnd {
  reason: string;
  exitCode: number;
}

export async function stopServices(checkoutRoot: string, services: LocalService[]): Promise<StopEnd> {
  const cutOff = new AbortController();
  process.on('exit', killRunningGroups);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => cutOff.abort());
  }

  const docker = await lookAtDocker(cutOff.signal);
  if (docker !== 'ready' && !cutOff.signal.aborted) {
    const why = docker === 'not running' ? 'Docker is not running, or you may not use it' : 'Docker is not installed';
    return { reason: `${why}, so nothing was stopped. A service that was running when Docker ended starts again with it.`, exitCode: 0 };
  }

  const stopped: string[] = [];
  const problems: string[] = [];
  const skipped: string[] = [];
  for (const service of services) {
    if (cutOff.signal.aborted) {
      break;
    }
    // Docker cannot read the compose file without it.
    if (!(await hasNeededFile(checkoutRoot, service))) {
      skipped.push(`${service.name} was not started from this folder: ${neededFileMissing(service)}.`);
      continue;
    }
    process.stdout.write(`Stopping ${service.name}. This can take a minute.\n`);
    if (await runCompose(checkoutRoot, service, ['stop'], cutOff.signal)) {
      stopped.push(service.name);
    } else {
      problems.push(`Docker could not stop ${service.name}. To see why, type: ${typedCompose(service, 'stop')}. Look for keys in its output before you send it to anyone.`);
    }
  }
  if (cutOff.signal.aborted) {
    return { reason: 'before all was done. Some services may still run; the same command goes on.', exitCode: 130 };
  }
  const done = stopped.length > 0 ? [`${stopped.join(', ')}. The data is kept, and Docker itself is still open.`] : [];
  return { reason: [...done, ...problems, ...skipped].join(' '), exitCode: problems.length > 0 ? 1 : 0 };
}
