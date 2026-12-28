// The steps from a source to a video in a folder: `brief` or takeIn reads the source, then
// `plan --stand-in` writes the words. All of it is what a person could type as a command, run in
// this process. Nothing here can spend money: the only plan command it knows is the free one.
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CliIo } from '../../cli/src/cli.ts';
import { forgetDraft, moveDraft } from '../../cli/src/draft-record.ts';
import { readDeckFile } from '../../cli/src/edit-files.ts';
import { PLAN_FINGERPRINT_FILE, fileSystemError } from '../../cli/src/plan-files.ts';
import { withPlanLock } from '../../cli/src/plan-lock.ts';
import { takeIn } from '../../cli/src/take-in.ts';
import type { IntakeInput, TakeInOptions } from '../../cli/src/take-in.ts';
import { createJobFileList } from '../../script-editor/job-file-list.ts';
import { readScriptView } from '../../script-editor/script-view.ts';
import { folderNameFor } from './add-video-folder.ts';
import type { MakingStep, NotebookChoice } from './new-video-types.ts';
import { sentenceWithoutFolder } from './problem-sentence.ts';

// Runs one command of the command line and gives its exit code. Whoever starts the app hands it in,
// without any key: cli.ts imports the app, so the app cannot import it.
export type RunCommand = (argv: string[], io: CliIo) => Promise<number>;

// Opens links and files, with `isolation` only inside a container, and never gets a key. The tests hand in readers that reach no network.
export type LinkTools = Pick<TakeInOptions, 'fetch' | 'safeFetch' | 'readRepository' | 'isolation'>;

// `sourceName` is for people: the name of the file, or what the link leads to.
export type VideoSource = { sourceName: string } & ({ kind: 'brief'; fileName: string; bytes: Uint8Array } | { kind: 'source'; input: IntakeInput; wholeFolder?: boolean });

export interface MakingProgress {
  onStep: (step: MakingStep) => void;
  onNoPictures: (reason: string) => void;
  // What the step does just now.
  onDoing: (sentence: string) => void;
}

export interface MakingTools extends MakingProgress {
  runCommand: RunCommand;
}

export interface ReadingTools extends MakingTools {
  links: LinkTools;
  // Aborted when the person has ended the app meanwhile.
  ending: AbortSignal;
}

// The video cannot be made. The messages are sentences for the page.
export class MakingProblem extends Error {
  readonly messages: string[];
  constructor(messages: string[]) {
    super(messages.join(' '));
    this.messages = messages;
  }
}

// Printed by `plan` when it has decided which scenes there are.
const SCENES_ARRANGED = 'Done: outline\n';

async function run(tools: MakingTools, folder: string, argv: string[], onPrint?: (text: string) => void): Promise<string> {
  let printed = '';
  let problems = '';
  const exitCode = await tools.runCommand(argv, {
    stdout: { write: (text) => ((printed += text), onPrint?.(text)) },
    stderr: { write: (text) => (problems += text) },
  });
  if (exitCode !== 0) {
    const lines = problems.split('\n').map((line) => sentenceWithoutFolder(line.trim(), folder));
    throw new MakingProblem(lines.filter((line) => line !== ''));
  }
  return printed;
}

// Reads a source into a project's empty folder: whatever it is, afterwards the folder holds what the
// story and the slides are made from. Only when a link leads to several notebooks it holds nothing,
// and the answer is the list to pick one from.
export async function readSource(tools: ReadingTools, source: VideoSource, folder: string): Promise<NotebookChoice | null> {
  tools.onStep('source');
  if (source.kind === 'brief') {
    await readBriefFile(tools, source, folder);
    return null;
  }
  const { links, ending } = tools;
  const taken = await takeIn(source.input, { ...links, outputDir: folder, signal: ending, wholeFolder: source.wholeFolder, onProgress: tools.onDoing });
  if (taken.status === 'choose' && 'link' in source.input) {
    return { state: 'choose', link: source.input.link, notebooks: taken.notebooks, mayBeMore: taken.mayBeMore };
  }
  if (taken.status !== 'ready') {
    throw new MakingProblem([taken.status === 'refused' ? taken.message : 'A file cannot hold several sources.']);
  }
  // Ctrl-C in a terminal also ends LibreOffice. That is no reason to keep slides without pictures.
  if (ending.aborted && (taken.kind === 'deck' || taken.kind === 'pdf') && (await lacksPictures(folder))) {
    throw new MakingProblem(['The app was ended before the slides were drawn.']);
  }
  return null;
}

async function lacksPictures(folder: string): Promise<boolean> {
  const deck = await readDeckFile(folder);
  return !deck.ok || deck.value.units.some((unit) => unit.background === null);
}

// The file is written with its own name, which the deck keeps as its source, and taken away again.
async function readBriefFile(tools: MakingTools, { fileName, bytes }: { fileName: string; bytes: Uint8Array }, folder: string): Promise<void> {
  const sourceFolder = join(folder, 'source');
  const path = join(sourceFolder, `${folderNameFor(fileName.replace(/\.[^.]*$/, ''))}.json`);
  await mkdir(sourceFolder);
  await writeFile(path, bytes);
  await run(tools, folder, ['brief', path, '--out', folder]);
  await rm(sourceFolder, { recursive: true });
}

// The titles of the scenes, as the editor shows them. Read the way the editor does, so a video that
// is called ready also opens.
async function readSceneTitles(folder: string): Promise<string[]> {
  const read = await readScriptView(folder, createJobFileList(folder, ''), { hasKey: false, freeDrivers: [] });
  if (!('view' in read)) {
    throw new MakingProblem(read.problems.map((problem) => sentenceWithoutFolder(problem, folder)));
  }
  return read.view.scenes.map((scene, index) => scene.title ?? `Scene ${index + 1}`);
}

// Makes the words for the slides in the folder, and with them the first cut.
export async function writeWords(tools: MakingTools, folder: string): Promise<{ sceneTitles: string[] }> {
  tools.onStep('scenes');
  await run(tools, folder, ['plan', folder, '--stand-in'], (text) => {
    if (text === SCENES_ARRANGED) {
      tools.onStep('words');
    }
  });
  return { sceneTitles: await readSceneTitles(folder) };
}

// Inside the project's folder, so that what is in it can be moved into place in one step each. A
// crash can leave it; the next making takes it away.
const WORK_FOLDER = '.first-cut';

// Makes slides and words from the brief.json that approving a story wrote. An earlier video is
// replaced only when the new one is finished; until then, and when the making fails, it stays as it was.
export async function makeFromStory(tools: MakingTools, folder: string): Promise<{ sceneTitles: string[] }> {
  const workFolder = join(folder, WORK_FOLDER);
  await rm(workFolder, { recursive: true, force: true });
  await mkdir(workFolder);
  try {
    tools.onStep('slides');
    await run(tools, folder, ['brief', join(folder, 'brief.json'), '--out', workFolder]);
    const made = await writeWords(tools, workFolder);
    const placed = await withPlanLock(folder, () => putInPlace(workFolder, folder));
    if (!placed.ok) {
      throw new MakingProblem([sentenceWithoutFolder(placed.issue.message, folder)]);
    }
    return made;
  } finally {
    await rm(workFolder, { recursive: true, force: true });
  }
}

// The earlier plan goes first and the new one comes last. If the computer stops in between, the
// project is a draft with an approved story, from which the video can be made again.
async function putInPlace(workFolder: string, folder: string): Promise<void> {
  await forgetDraft(folder);
  await setAside(folder, 'plan');
  await setAside(folder, 'deck');
  for (const name of ['deck.json', 'plan-cost.json', PLAN_FINGERPRINT_FILE, 'plan.json']) {
    await rename(join(workFolder, name), join(folder, name));
  }
  await moveDraft(workFolder, folder);
}

// As the `brief` command does with a deck that it replaces.
async function setAside(folder: string, name: 'plan' | 'deck'): Promise<void> {
  try {
    await rename(join(folder, `${name}.json`), join(folder, `${name}.previous.json`));
  } catch (error) {
    if (fileSystemError(error)?.code !== 'ENOENT') throw error;
  }
}
