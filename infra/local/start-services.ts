// Starts the services beside the page. The page never waits for this, and nothing that goes wrong
// here reaches it: each problem becomes one line.
import { setTimeout as wait } from 'node:timers/promises';
import { hasNeededFile, isDockerRunning, lookAtDocker, neededFileMissing, runBesidePage, runCompose, typedCompose } from './docker.ts';
import type { LocalService } from './services.ts';

export interface ServiceTimes {
  // How often to look whether Docker, or a service, is ready.
  lookEveryMs: number;
  // How often to say that something is still going on.
  sayEveryMs: number;
  dockerLimitMs: number;
  answerLimitMs: number;
}

export interface ServiceSettings {
  // The user's own checkout. It has the .env files, and no push changes it, so a push cannot
  // change what runs in Docker.
  checkoutRoot: string;
  services: LocalService[];
  platform: string;
  times: ServiceTimes;
}

const ANSWER_LIMIT_MS = 5_000;
const KEYS_NOTE = 'Look for keys in its output before you send it to anyone.';
const AGAIN = 'Then press Ctrl-C and run npm run local again.';

export class ServiceStarter {
  private readonly settings: ServiceSettings;
  // What the last lines tell the user about.
  private readonly started = new Set<LocalService>();
  private readonly startedInPart = new Set<LocalService>();

  constructor(settings: ServiceSettings) {
    this.settings = settings;
  }

  async start(say: (line: string) => void, stop: AbortSignal): Promise<void> {
    const { checkoutRoot, services } = this.settings;
    const startable: LocalService[] = [];
    for (const service of services) {
      if (await hasNeededFile(checkoutRoot, service)) {
        startable.push(service);
      } else {
        say(`${service.name} is not started: ${neededFileMissing(service)}. To make it: ${service.howToMakeFile}. The page works without it.`);
      }
    }
    // Docker is not opened for nothing.
    if (startable.length === 0) {
      return;
    }
    const dockerProblem = await this.makeDockerReady(say, stop);
    if (stop.aborted) {
      return;
    }
    if (dockerProblem !== null) {
      const names = startable.map((service) => service.name).join(', ');
      say(`${dockerProblem} Not started: ${names}. The page works without it.`);
      return;
    }
    await Promise.all(startable.map((service) => this.startService(service, say, stop)));
  }

  // To be said when the command ends.
  lastLines(): string[] {
    const running = [...this.started].map((service) => `${service.name} goes on running in Docker. To stop it: npm run local -- stop`);
    const inPart = [...this.startedInPart].map((service) => `${service.name} may be running in part in Docker. npm run local starts the rest; npm run local -- stop stops it.`);
    return [...running, ...inPart];
  }

  // Null when Docker can be used.
  private async makeDockerReady(say: (line: string) => void, stop: AbortSignal): Promise<string | null> {
    const state = await lookAtDocker(stop);
    if (state === 'ready' || stop.aborted) {
      return null;
    }
    if (state === 'not installed') {
      return 'Docker is not installed, or its command docker is not on your PATH (https://docs.docker.com/get-started/get-docker/).';
    }
    if (this.settings.platform !== 'darwin') {
      return `Docker is not running, or you may not use it. Start it, on most Linux systems with: sudo systemctl start docker. ${AGAIN}`;
    }

    say('Docker is not running, so it is being opened. If its window asks something, answer it there.');
    const opened = await runBesidePage('open', ['-a', 'Docker'], stop);
    if (opened.exitCode !== 0) {
      return `The Docker app could not be opened. Open it yourself. ${AGAIN}`;
    }
    const isReady = await this.waitUntil(() => isDockerRunning(stop), this.settings.times.dockerLimitMs, stop, () => say('Still waiting for Docker.'));
    return isReady ? null : `Docker is still not ready. Look at its window. ${AGAIN}`;
  }

  private async startService(service: LocalService, say: (line: string) => void, stop: AbortSignal): Promise<void> {
    const { checkoutRoot, times } = this.settings;
    this.startedInPart.add(service);
    say(`Starting ${service.name} in Docker. The first time it is downloaded, which takes some minutes. You can use the page meanwhile.`);
    const reminder = setInterval(() => say(`Docker is still starting ${service.name}.`), times.sayEveryMs);
    const isUp = await runCompose(checkoutRoot, service, ['up', '-d'], stop);
    clearInterval(reminder);
    if (stop.aborted) {
      return;
    }
    if (!isUp) {
      say(`Docker could not start ${service.name}; the page works without it. To see why, type in another window: ${typedCompose(service, 'up -d')}. ${KEYS_NOTE}`);
      return;
    }
    this.startedInPart.delete(service);
    this.started.add(service);

    const hasAnswered = await this.waitUntil(() => answers(service.address, stop), times.answerLimitMs, stop);
    if (hasAnswered) {
      say(`${service.name} answers at ${service.address}`);
    } else if (!stop.aborted) {
      say(`${service.name} was started but does not answer yet at ${service.address}. To look, type in another window: ${typedCompose(service, 'logs')}. ${KEYS_NOTE}`);
    }
  }

  // False when the time is over or the command ends.
  private async waitUntil(isReady: () => Promise<boolean>, limitMs: number, stop: AbortSignal, remind = () => {}): Promise<boolean> {
    const giveUpAt = performance.now() + limitMs;
    const reminder = setInterval(remind, this.settings.times.sayEveryMs);
    try {
      while (!stop.aborted && performance.now() < giveUpAt) {
        if (await isReady()) {
          return true;
        }
        // Ends early, with an error, when the command ends.
        await wait(this.settings.times.lookEveryMs, undefined, { signal: stop }).catch(() => undefined);
      }
      return false;
    } finally {
      clearInterval(reminder);
    }
  }
}

async function answers(address: string, stop: AbortSignal): Promise<boolean> {
  try {
    const signal = AbortSignal.any([stop, AbortSignal.timeout(ANSWER_LIMIT_MS)]);
    const response = await fetch(address, { redirect: 'manual', signal });
    await response.body?.cancel();
    // 5xx: the server is there but not ready.
    return response.status < 500;
  } catch {
    return false;
  }
}
