// The first step of a new video: a link or a file that a person gives, turned into material in a
// folder. The web app's server and the `take` command both call takeIn. It works out what was
// given, fetches it when it is a link, and hands it to the reader for its kind.
//
// Documents and web pages become source.json. PowerPoint decks, PDFs and notebooks become
// deck.json with their pictures in assets/, as with `decompose`. What was given is a stranger's:
// it is read as text, never run, and never taken for an instruction.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { MAX_INTAKE_BYTES } from '../../../packages/contracts/src/intake-files.ts';
import { printableJson } from '../../../packages/contracts/src/printable-text.ts';
import { SOURCE_MATERIAL_FILE } from '../../../packages/contracts/src/source-material.ts';
import type { SourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import { sourceGaps } from '../../../packages/contracts/src/source-gaps.ts';
import { decomposeFile } from '../../media-executor/src/decompose-file.ts';
import { DeckReadError } from '../../media-executor/src/errors.ts';
import type { DeckReadErrorCode } from '../../media-executor/src/errors.ts';
import { documentFormat, readDocument } from '../../media-executor/src/document/read-document.ts';
import type { DocumentFormat } from '../../media-executor/src/document/read-document.ts';
import { readUntrustedSource } from '../../media-executor/src/isolation/read-untrusted-file.ts';
import type { Isolation } from '../../media-executor/src/isolation/read-untrusted-file.ts';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { sniffDeckFormat } from '../../media-executor/src/sniff.ts';
import type { DeckFormat } from '../../media-executor/src/sniff.ts';
import { GitHubError } from '../../orchestrator/sources/github/github-errors.ts';
import { readRepository } from '../../orchestrator/sources/github/read-repository.ts';
import { IntakeError } from '../../orchestrator/sources/intake/intake-error.ts';
import type { IntakeErrorCode } from '../../orchestrator/sources/intake/intake-error.ts';
import { openLink } from '../../orchestrator/sources/intake/open-link.ts';
import type { FileToRead, NotebookChoice, RepositoryToRead } from '../../orchestrator/sources/intake/open-link.ts';
import { recogniseLink } from '../../orchestrator/sources/intake/recognise-link.ts';
import { fileNotSupported } from '../../orchestrator/sources/intake/refused-file.ts';
import { safeFetch } from '../../orchestrator/sources/intake/safe-fetch.ts';
import type { SafeFetch } from '../../orchestrator/sources/intake/safe-fetch.ts';
import { fileSystemError } from './plan-files.ts';
import { asIntakeError, githubSentence, isolatedReadError } from './reading-refusal.ts';

const DECK_FILE = 'deck.json';

export type IntakeInput = { link: string } | { filename: string; bytes: Uint8Array };

export interface TakeInOptions {
  // An empty or missing folder. Nothing is written anywhere else.
  outputDir: string;
  // Only for GitHub's own interface; other links go through safeFetch.
  fetch: typeof fetch;
  signal?: AbortSignal;
  // For a link to a folder: read all of it instead of offering its notebooks to choose from.
  wholeFolder?: boolean;
  // One short sentence for each step, when it starts.
  onProgress?: (sentence: string) => void;
  now?: () => Date;
  // Open the file only inside a container (docs/untrusted-files.md). Needed wherever people other
  // than the one who runs this program can give a file or a link.
  isolation?: Isolation | undefined;
  // For tests, which reach no network.
  safeFetch?: SafeFetch;
  readRepository?: typeof readRepository;
}

export interface TakenIn {
  status: 'ready';
  file: typeof SOURCE_MATERIAL_FILE | typeof DECK_FILE;
  title: string;
  kind: SourceMaterial['kind'];
  // How many passages, slides, pages or cells there are.
  partCount: number;
  // What could not be read, as plain sentences.
  leftOut: string[];
}

export interface NotTakenIn {
  status: 'refused';
  code: IntakeErrorCode | 'github_refused';
  message: string;
}

export type IntakeResult = TakenIn | ({ status: 'choose' } & Omit<NotebookChoice, 'kind'>) | NotTakenIn;

export async function takeIn(input: IntakeInput, options: TakeInOptions): Promise<IntakeResult> {
  try {
    if ('bytes' in input) {
      return await readFileGiven({ kind: 'file', filename: input.filename, bytes: input.bytes, contentType: '' }, options);
    }
    const link = recogniseLink(input.link);
    options.onProgress?.(link.kind === 'folder' ? 'Looking into the folder' : 'Opening the link');
    const opened = await openLink(link, { safeFetch: options.safeFetch ?? safeFetch, fetch: options.fetch, signal: options.signal, wholeFolder: options.wholeFolder });
    switch (opened.kind) {
      case 'choose':
        return { status: 'choose', notebooks: opened.notebooks, mayBeMore: opened.mayBeMore };
      case 'repository':
        return await readRepositoryGiven(opened, options);
      case 'file':
        return await readFileGiven(opened, options);
    }
  } catch (error) {
    // A file that could not be written is told as it is: some of the others may be there already.
    // Only such an error has a path.
    const couldNotWrite = fileSystemError(error)?.path !== undefined;
    if (options.signal?.aborted && !couldNotWrite) {
      return { status: 'refused', code: 'stopped', message: 'Opening the link was stopped.' };
    }
    if (error instanceof IntakeError) {
      return { status: 'refused', code: error.code, message: error.message };
    }
    if (error instanceof GitHubError) {
      return { status: 'refused', code: 'github_refused', message: githubSentence(error) };
    }
    throw error;
  }
}

// The repository reader takes no signal, so each of its requests ends with the user's instead.
function stoppable({ fetch: send, signal: stop }: TakeInOptions): typeof fetch {
  if (stop === undefined) {
    return send;
  }
  return (address, init) => send(address, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, stop]) : stop });
}

async function readRepositoryGiven(repository: RepositoryToRead, options: TakeInOptions): Promise<IntakeResult> {
  options.onProgress?.('Reading the repository');
  const { kind: _kind, ...name } = repository;
  const read = options.readRepository ?? readRepository;
  // No token, so that a link can never reach a private repository.
  const material = await read(name, { fetch: stoppable(options), token: null, now: options.now ?? (() => new Date()) });
  return writeMaterial(material, options);
}

type GivenFile = Omit<FileToRead, 'url'> & { url?: string };

async function readFileGiven(file: GivenFile, options: TakeInOptions): Promise<IntakeResult> {
  if (file.bytes.length > MAX_INTAKE_BYTES) {
    throw new IntakeError('too_large', `That file is larger than ${MAX_INTAKE_BYTES / 1_000_000} MB, which is the most that can be read.`);
  }
  if (file.bytes.length === 0) {
    throw new IntakeError('nothing_to_read', 'There is nothing in that file.');
  }
  if (options.isolation !== undefined) {
    return readFileIsolated(file, options.isolation, options);
  }
  const deckFormat = await sniffDeckFormat(file.bytes, file.filename);
  if (deckFormat !== null) {
    return readDeckGiven(file, deckFormat, options);
  }
  const format = await documentFormat(file.bytes, file.filename, file.contentType);
  if (format === null) {
    throw fileNotSupported(file.filename, file.bytes);
  }
  return readDocumentGiven(file, format, options);
}

// Nothing of the file is looked at here, so its kind is known only afterwards.
async function readFileIsolated(file: GivenFile, isolation: Isolation, options: TakeInOptions): Promise<IntakeResult> {
  options.onProgress?.('Reading the file');
  const source = { filename: file.filename, contentType: file.contentType, url: file.url, readAt: readingTime(options) };
  const read = await readUntrustedSource(file.bytes, source, { ...isolation, outputDir: options.outputDir, signal: options.signal });
  switch (read.status) {
    case 'read':
      return writeDeck(read.deck, read.format, file, options);
    case 'document':
      return writeMaterial(read.material, options);
    case 'refused':
      throw read.format === null ? fileNotSupported(file.filename, file.bytes) : asIntakeError(new DeckReadError(read.code as DeckReadErrorCode, read.message), read.format);
    case 'failed':
      throw isolatedReadError(read.code);
  }
}

function readingTime(options: TakeInOptions): string {
  return (options.now ?? (() => new Date()))().toISOString();
}

async function readDocumentGiven(file: GivenFile, format: DocumentFormat, options: TakeInOptions): Promise<IntakeResult> {
  options.onProgress?.(format === 'html' ? 'Reading the page' : 'Reading the document');
  const origin = { filename: file.filename, readAt: readingTime(options), ...(file.url === undefined ? {} : { url: file.url }) };
  let material: SourceMaterial;
  try {
    material = await readDocument(file.bytes, format, origin, file.contentType);
  } catch (error) {
    throw asIntakeError(error, format);
  }
  return writeMaterial(material, options);
}

const DECK_KIND: Readonly<Record<DeckFormat, SourceMaterial['kind']>> = { pptx: 'deck', pdf: 'pdf', ipynb: 'notebook' };
const DECK_WORDS: Readonly<Record<DeckFormat, string>> = { pptx: 'Reading the slides', pdf: 'Reading the PDF', ipynb: 'Reading the notebook' };

async function readDeckGiven(file: GivenFile, format: DeckFormat, options: TakeInOptions): Promise<IntakeResult> {
  options.onProgress?.(DECK_WORDS[format]);
  let deck: Deck;
  try {
    deck = (await decomposeFile(file.bytes, file.filename, { outputDir: options.outputDir })).deck;
  } catch (error) {
    throw asIntakeError(error, format);
  }
  return writeDeck(deck, format, file, options);
}

async function writeDeck(deck: Deck, format: DeckFormat, file: GivenFile, options: TakeInOptions): Promise<TakenIn> {
  // So that people can open the original.
  const withAddress = file.url?.startsWith('https://') ? { ...deck, source: { ...deck.source, url: file.url } } : deck;
  await mkdir(options.outputDir, { recursive: true });
  await writeFileAtomically(join(options.outputDir, DECK_FILE), `${JSON.stringify(withAddress, null, 2)}\n`);
  return {
    status: 'ready',
    file: DECK_FILE,
    title: file.filename,
    kind: DECK_KIND[format],
    partCount: deck.units.length,
    leftOut: sourceGaps(deck).map((gap) => gap.reason),
  };
}

async function writeMaterial(material: SourceMaterial, options: TakeInOptions): Promise<TakenIn> {
  await mkdir(options.outputDir, { recursive: true });
  await writeFileAtomically(join(options.outputDir, SOURCE_MATERIAL_FILE), `${printableJson(material, 2)}\n`);
  return {
    status: 'ready',
    file: SOURCE_MATERIAL_FILE,
    title: material.title,
    kind: material.kind,
    partCount: material.passages.length,
    // The place too: a repository can have the same gap in many folders.
    leftOut: material.gaps.map((gap) => `${gap.place}: ${gap.reason}`),
  };
}
