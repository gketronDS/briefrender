// The sentences of the `project` commands that more than one of them prints.
import { LONG_TEXT, quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { CliIo } from './cli.ts';
import { EARLIER_TRY_NOT_KNOWN, UNAVAILABLE } from './project-outcome.ts';
import type { FailedSave, LeftLock, NotKnown } from './project-outcome.ts';
import type { Refused } from './project-refusal.ts';
import type { MissingFiles } from './project-status.ts';
import type { NotKept } from './unstored-files.ts';

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
const SHOWN_PLACES = 5;

export function printLines(stream: CliIo['stdout'], lines: readonly string[]): void {
  stream.write(lines.map((line) => `${line}\n`).join(''));
}

export function printLeftLock(io: CliIo, { lockProblem }: LeftLock): void {
  printLines(io.stderr, lockProblem === undefined ? [] : [lockProblem]);
}

export function printFailure(io: CliIo, failure: Refused | NotKnown): number {
  printLines(io.stderr, [messageOf(failure)]);
  return EXIT_FAILED;
}

export function messageOf(failure: Refused | NotKnown): string {
  return failure.status === 'unknown' ? failure.message : failure.refusal.message;
}

// For a save. "Not saved" is said only when the folder holds a change and no earlier save can have
// worked: the person would otherwise believe that their work is stored nowhere.
export function printUnsaved(io: CliIo, failure: FailedSave): number {
  const { earlierSave } = failure;
  if (earlierSave.status === 'found') {
    printLines(io.stderr, [earlierSaveLine(earlierSave.versionNumber), laterChangesLine(failure)]);
    return EXIT_FAILED;
  }
  if (earlierSave.status === 'not_known') {
    printNothingNow(io, failure);
    const isSaidAlready = failure.status === 'unknown' || failure.refusal.message === UNAVAILABLE;
    printLines(io.stderr, isSaidAlready ? [] : [EARLIER_TRY_NOT_KNOWN]);
    return EXIT_FAILED;
  }
  if (earlierSave.status === 'voice_found') {
    printLines(io.stderr, [earlierVoiceLine(earlierSave.trackNumber)]);
    return printNothingNow(io, failure);
  }
  if (earlierSave.status === 'not_compared') {
    printNothingNow(io, failure);
    printLines(io.stderr, [`The folder came from version ${earlierSave.versionNumber}, which is saved. It was not found out whether anything has changed since.`]);
    return EXIT_FAILED;
  }
  return printWithStart(io, failure, 'Not saved');
}

export function earlierSaveLine(versionNumber: number): string {
  return `The earlier save worked: it is version ${versionNumber}.`;
}

export function earlierVoiceLine(trackNumber: number): string {
  return `The voice of the earlier save was kept: it is track ${trackNumber}.`;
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
  return refusal.message === UNAVAILABLE ? 'the database cannot be reached.' : refusal.message.replace(/^(Not|The voice was not) saved: /, '');
}

// The first few places of a long list, such as "assets/a.png", "assets/b.png" and 7 more.
export function shortList(places: readonly string[], shownCount = SHOWN_PLACES): string {
  const shown = places.slice(0, shownCount).map((place) => quoted(place)).join(', ');
  const hiddenCount = places.length - shownCount;
  return hiddenCount > 0 ? `${shown} and ${hiddenCount} more` : shown;
}

export function otherDeckLine(projectName: string): string {
  return `This is now another deck in the project ${quoted(projectName)}. If it was meant to be a new project, delete project.json in your folder and use project create.`;
}

export function storedAgainLines(paths: readonly string[]): string[] {
  return paths.length === 0 ? [] : [`Missing from the objects folder, and now stored again from your folder: ${shortList(paths)}`];
}

// The advice to save is given only for what the folder holds. Another folder may hold the rest.
export function missingLines({ inFolder, elsewhere }: MissingFiles, folder: string): string[] {
  const inFolderLines = inFolder.length === 0 ? [] : [
    `Missing from the objects folder, so keep your folder: ${shortList(inFolder, inFolder.length)}`,
    `If BRIEFRENDER_OBJECTS_FOLDER names the right folder, this stores them again: ${saveCommand(folder)}`,
  ];
  const elsewhereLines = elsewhere.length === 0 ? [] : [
    `Missing from the objects folder, and saving your folder does not store them again: ${shortList(elsewhere, elsewhere.length)}`,
  ];
  return [...inFolderLines, ...elsewhereLines];
}

export function notKeptLines(notKept: NotKept, folder: string): string[] {
  const names = [...notKept.files, ...notKept.voiceFiles.map((path) => quoted(path, LONG_TEXT))];
  const files = names.length === 0 ? [] : [`Not kept, so only in this folder: ${names.join(', ')}`];
  return notKept.original === 'not_kept' ? [...files, originalAdvice(folder)] : files;
}

export function originalAdvice(folder: string): string {
  return `The original PowerPoint file of this deck is not kept; to add it, run: ${saveCommand(folder)} --original <deck.pptx>`;
}

// As the person can copy it into a terminal.
export function saveCommand(folder: string): string {
  return `npm run cli -- project save ${shellWord(folder)}`;
}

// A word of a command that the person may copy into a terminal.
function shellWord(word: string): string {
  return /^[\w./~-]+$/.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`;
}
