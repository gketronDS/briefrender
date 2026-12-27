// Starts the services beside the page. The page never waits for this, and nothing that goes wrong
// here reaches it: each problem becomes one line.
import { setTimeout as wait } from 'node:timers/promises';
import type { ServiceState } from '../try-loop/loop-lock.ts';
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
const AGAIN = 'Then type npm run on again.';

type Say = (line: string) => void;

export class ServiceStarter {
  private readonly settings: ServiceSettings;
  // Null: Docker may take as long as it needs, for example for a download.
  private readonly startLimitMs: number | null;
  // One entry for each service, in the order of the list.
  private states: ServiceState[] = [];
  private onStates: (states: ServiceState[]) => void = () => {};
  // What the last lines tell the user about.
  private readonly started = new Set<LocalService>();
  private readonly startedInPart = new Set<LocalService>();

  constructor(settings: ServiceSettings, startLimitMs: number | null = null) {
    this.settings = settings;
    this.startLimitMs = startLimitMs;
  }

  // `onStates` is called at once, and again whenever something changes.
  async start(say: Say, stop: AbortSignal, onStates: (states: ServiceState[]) => void): Promise<void> {
    const { checkoutRoot, services } = this.settings;
    this.onStates = onStates;
    this.states = services.map(({ name }) => ({ name, state: 'starting', isAccepted: false, line: `${name} is still starting.` }));
    onStates(this.states);
    const startable: LocalService[] = [];
    for (const service of services) {
      if (await hasNeededFile(checkoutRoot, service)) {
        startable.push(service);
      } else {
        const line = `${service.name} is not started: ${neededFileMissing(service)}. ${service.howToGetFile} The page works without it.`;
        say(line);
        this.note(service, 'problem', line);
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
      for (const service of startable) {
        const line = `${service.name} is not started. ${dockerProblem} The page works without it.`;
        say(line);
        this.note(service, 'problem', line);
      }
      return;
    }
    await Promise.all(startable.map((service) => this.startService(service, say, stop)));
  }

  // To be said when the command ends.
  lastLines(): string[] {
    const running = [...this.started].map((service) => `${service.name} goes on running in Docker. To stop it: npm run off`);
    const inPart = [...this.startedInPart].map((service) => `${service.name} may be running in part in Docker. npm run on starts the rest; npm run off stops it.`);
    return [...running, ...inPart];
  }

  private note(service: LocalService, state: ServiceState['state'], line: string, isAccepted = false): void {
    this.states = this.states.map((earlier) => (earlier.name === service.name ? { name: service.name, state, isAccepted, line } : earlier));
    this.onStates(this.states);
  }

  // Null when Docker can be used.
  private async makeDockerReady(say: Say, stop: AbortSignal): Promise<string | null> {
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

  private async startService(service: LocalService, say: Say, stop: AbortSignal): Promise<void> {
    const { checkoutRoot, times } = this.settings;
    this.startedInPart.add(service);
    say(`Starting ${service.name} in Docker. The first time it is downloaded, which takes some minutes. You can use the page meanwhile.`);
    const reminder = setInterval(() => say(`Docker is still starting ${service.name}.`), times.sayEveryMs);
    const limit = this.startLimitMs === null ? null : AbortSignal.timeout(this.startLimitMs);
    const isUp = await runCompose(checkoutRoot, service, ['up', '-d'], limit === null ? stop : AbortSignal.any([stop, limit]));
    clearInterval(reminder);
    if (stop.aborted) {
      return;
    }
    if (!isUp) {
      const line = limit?.aborted
        ? `Docker has not finished starting ${service.name}, so this was cut off; the page works without it. To let it take its time in the background, type npm run off and then npm run on.`
        : `Docker could not start ${service.name}; the page works without it. To see why, type: ${typedCompose(service, 'up -d')}. ${KEYS_NOTE}`;
      say(line);
      this.note(service, 'problem', line);
      return;
    }
    this.startedInPart.delete(service);
    this.started.add(service);
    this.note(service, 'starting', `${service.name} is still starting.`, true);

    const hasAnswered = await this.waitUntil(() => answers(service.address, stop), times.answerLimitMs, stop);
    if (hasAnswered) {
      const line = `${service.name} answers at ${service.address}`;
      say(line);
      this.note(service, 'answers', line, true);
    } else if (!stop.aborted) {
      const line = `${service.name} was started but does not answer yet at ${service.address}. To look, type: ${typedCompose(service, 'logs')}. ${KEYS_NOTE}`;
      say(line);
      this.note(service, 'problem', line, true);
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

export async function answers(address: string, stop: AbortSignal): Promise<boolean> {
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
