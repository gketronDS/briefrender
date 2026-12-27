// The sentences of the `project` commands that more than one of them prints.
import type { CliIo } from './cli.ts';
import type { NotKnown } from './project-outcome.ts';
import type { Refused } from './project-refusal.ts';
import type { NotKept } from './unstored-files.ts';

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;

export function printLines(stream: CliIo['stdout'], lines: readonly string[]): void {
  stream.write(lines.map((line) => `${line}\n`).join(''));
}

export function printFailure(io: CliIo, failure: Refused | NotKnown): number {
  printLines(io.stderr, [failure.status === 'unknown' ? failure.message : failure.refusal.message]);
  return EXIT_FAILED;
}

// For the commands that save. A refusal means that nothing was saved, and the line says so.
export function printUnsaved(io: CliIo, failure: Refused | NotKnown): number {
  if (failure.status === 'unknown') {
    return printFailure(io, failure);
  }
  const { message } = failure.refusal;
  printLines(io.stderr, [message.startsWith('Not saved') ? message : `Not saved: ${message}`]);
  return EXIT_FAILED;
}

export function notKeptLines(notKept: NotKept, folder: string): string[] {
  const files = notKept.files.length === 0 ? [] : [`Not kept, so only in this folder: ${notKept.files.join(', ')}`];
  return notKept.original === 'not_kept' ? [...files, originalAdvice(folder)] : files;
}

export function originalAdvice(folder: string): string {
  return `The original PowerPoint file is not kept; to add it, run: npm run cli -- project save ${shellWord(folder)} --original <deck.pptx>`;
}

// A word of a command that the person may copy into a terminal.
function shellWord(word: string): string {
  return /^[\w./~-]+$/.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`;
}
