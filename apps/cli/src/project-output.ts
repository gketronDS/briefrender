// The sentences of the `project` commands that more than one of them prints.
import type { CliIo } from './cli.ts';
import { EARLIER_TRY_NOT_KNOWN, UNAVAILABLE } from './project-outcome.ts';
import type { FailedSave, NotKnown } from './project-outcome.ts';
import type { Refused } from './project-refusal.ts';
import type { NotKept } from './unstored-files.ts';

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;

export function printLines(stream: CliIo['stdout'], lines: readonly string[]): void {
  stream.write(lines.map((line) => `${line}\n`).join(''));
}

export function printFailure(io: CliIo, failure: Refused | NotKnown): number {
  printLines(io.stderr, [messageOf(failure)]);
  return EXIT_FAILED;
}

export function messageOf(failure: Refused | NotKnown): string {
  return failure.status === 'unknown' ? failure.message : failure.refusal.message;
}

// For a save. "Not saved" is said only when no earlier save of the folder can have worked: the
// person would otherwise believe that their work is stored nowhere.
export function printUnsaved(io: CliIo, failure: FailedSave): number {
  const { earlierSave } = failure;
  if (earlierSave.status === 'found') {
    printLines(io.stderr, [`The earlier save worked: it is version ${earlierSave.versionNumber}.`, laterChangesLine(failure)]);
    return EXIT_FAILED;
  }
  if (earlierSave.status === 'not_known') {
    printNothingNow(io, failure);
    const isSaidAlready = failure.status === 'unknown' || failure.refusal.message === UNAVAILABLE;
    printLines(io.stderr, isSaidAlready ? [] : [EARLIER_TRY_NOT_KNOWN]);
    return EXIT_FAILED;
  }
  return printWithStart(io, failure, 'Not saved');
}

// For a save that keeps no note of an earlier try, such as `create`: only this try is spoken of.
export function printNothingNow(io: CliIo, failure: Refused | NotKnown): number {
  return printWithStart(io, failure, 'Nothing was saved now');
}

function printWithStart(io: CliIo, failure: Refused | NotKnown, start: string): number {
  if (failure.status === 'unknown' || failure.refusal.message === UNAVAILABLE) {
    return printFailure(io, failure);
  }
  printLines(io.stderr, [`${start}: ${reasonOf(failure)}`]);
  return EXIT_FAILED;
}

function laterChangesLine(failure: Refused | NotKnown): string {
  return failure.status === 'unknown'
    ? `About the changes made since then: ${failure.message}`
    : `Changes made since then, if there are any, were not saved: ${reasonOf(failure)}`;
}

// Some refusals of the operations begin with "Not saved" themselves.
export function reasonOf({ refusal }: Refused): string {
  return refusal.message === UNAVAILABLE ? 'the database cannot be reached.' : refusal.message.replace(/^Not saved: /, '');
}

export function notKeptLines(notKept: NotKept, folder: string): string[] {
  const files = notKept.files.length === 0 ? [] : [`Not kept, so only in this folder: ${notKept.files.join(', ')}`];
  return notKept.original === 'not_kept' ? [...files, originalAdvice(folder)] : files;
}

export function originalAdvice(folder: string): string {
  return `The original PowerPoint file of this deck is not kept; to add it, run: npm run cli -- project save ${shellWord(folder)} --original <deck.pptx>`;
}

// A word of a command that the person may copy into a terminal.
function shellWord(word: string): string {
  return /^[\w./~-]+$/.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`;
}
