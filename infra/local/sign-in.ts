// What the user signs in to a service with. This is the only code that reads the values of a
// .env file, and only the two that the service names. The password goes to the clipboard and
// nowhere else: not into an argument, which other programs can see, nor into a message.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { printableLine } from '../../packages/contracts/src/printable-text.ts';
import { pageEnvironment } from '../try-loop/environment.ts';
import { runProgram } from '../try-loop/run-program.ts';
import type { LocalService } from './services.ts';

const COPY_LIMIT_MS = 5_000;

// Lines to print; they never hold the password.
export async function describeSignIn(root: string, service: LocalService): Promise<string[]> {
  const { folder, neededFile, signIn } = service;
  const text = await readFile(join(root, folder, neededFile), 'utf8').catch(() => '');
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
