// What the user signs in to a service with. This is the only code that reads the values of a
// .env file, and only the two that the service names. The password goes to the clipboard and
// nowhere else: not into an argument, which other programs can see, nor into a message.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { printableLine } from '../../packages/contracts/src/printable-text.ts';
import { pageEnvironment } from '../try-loop/environment.ts';
import type { ServiceState } from '../try-loop/loop-lock.ts';
import { runProgram } from '../try-loop/run-program.ts';
import type { LocalService, ServiceSecrets } from './services.ts';

const COPY_LIMIT_MS = 5_000;

// The sign-ins of one run of `npm run on`. Each password is copied once, so that something the
// user copies later is not replaced.
export class SignIns {
  private readonly settings: { checkoutRoot: string; services: LocalService[] };
  private readonly say: (line: string) => void;
  private readonly found = new Map<LocalService, Promise<string[]>>();

  constructor(settings: { checkoutRoot: string; services: LocalService[] }, say: (line: string) => void) {
    this.settings = settings;
    this.say = say;
  }

  // Copies the password of each service whose start Docker has accepted. Nothing waits for this;
  // `linesFor` does.
  prepare(states: ServiceState[]): void {
    for (const service of this.settings.services) {
      const now = states.find((state) => state.name === service.name);
      if (!now?.isAccepted || this.found.has(service)) {
        continue;
      }
      const lines = this.linesFor(service);
      if (now.state === 'starting') {
        // Said at once, because the user may not wait for the summary.
        void lines.then((all) => all.forEach((line) => this.say(`${service.name}: ${line}`)));
      }
    }
  }

  // Lines to print; they never hold the password. Copies it if that has not been done.
  linesFor(service: LocalService): Promise<string[]> {
    const lines = this.found.get(service) ?? describeSignIn(this.settings.checkoutRoot, service);
    this.found.set(service, lines);
    return lines;
  }

  // Also true while the copying is still going on.
  wasCopied(service: LocalService): boolean {
    return this.found.has(service);
  }

  async hasPassword(service: LocalService): Promise<boolean> {
    const { folder, secrets } = service;
    return secrets !== null && readValue(await readEnvFile(this.settings.checkoutRoot, folder, secrets), secrets.signIn.passwordName) !== '';
  }
}

function readEnvFile(root: string, folder: string, { neededFile }: ServiceSecrets): Promise<string> {
  return readFile(join(root, folder, neededFile), 'utf8').catch(() => '');
}

async function describeSignIn(root: string, service: LocalService): Promise<string[]> {
  const { folder, secrets } = service;
  if (secrets === null) {
    return [];
  }
  const { neededFile, signIn } = secrets;
  const text = await readEnvFile(root, folder, secrets);
  const email = readValue(text, signIn.emailName);
  const password = readValue(text, signIn.passwordName);

  const who = email === '' ? '' : `Sign in as ${printableLine(email, { maxLength: 300 })}. `;
  if (password !== '' && (await copyToClipboard(password))) {
    return [`${who}The password it was set up with is on the clipboard.`];
  }
  return [`${who}The password it was set up with is ${signIn.passwordName} in ${folder}/${neededFile}.`];
}

// The value of one name in the text of a .env file, or ''. As Docker does, the last line with the
// name counts, and quotes around the value do not belong to it.
export function readValue(text: string, name: string): string {
  const line = text.split(/\r?\n/).findLast((candidate) => candidate.startsWith(`${name}=`));
  const value = line?.slice(name.length + 1).trim() ?? '';
  const quoted = /^(["'])(.*)\1$/.exec(value);
  return quoted?.[2] ?? value;
}

// False when this computer has no `pbcopy`, which comes with every Mac.
async function copyToClipboard(text: string): Promise<boolean> {
  const copied = await runProgram('pbcopy', [], {
    cwd: process.cwd(),
    env: pageEnvironment(process.env),
    isKillable: true,
    input: text,
    limitMs: COPY_LIMIT_MS,
  });
  return copied.exitCode === 0;
}
