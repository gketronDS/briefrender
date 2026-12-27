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
import { printableJson, printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { SOURCE_MATERIAL_FILE } from '../../../packages/contracts/src/source-material.ts';
import type { SourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import { sourceGaps } from '../../../packages/contracts/src/source-gaps.ts';
import { decomposeFile } from '../../media-executor/src/decompose-file.ts';
import { documentFormat, readDocument } from '../../media-executor/src/document/read-document.ts';
import type { DocumentFormat } from '../../media-executor/src/document/read-document.ts';
import { DeckReadError } from '../../media-executor/src/errors.ts';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { sniffDeckFormat } from '../../media-executor/src/sniff.ts';
import type { DeckFormat } from '../../media-executor/src/sniff.ts';
import { GitHubError } from '../../orchestrator/sources/github/github-errors.ts';
import { IntakeError } from '../../orchestrator/sources/intake/intake-error.ts';
import type { IntakeErrorCode } from '../../orchestrator/sources/intake/intake-error.ts';
import { openLink } from '../../orchestrator/sources/intake/open-link.ts';
import type { FileToRead, NotebookChoice, RepositoryToRead } from '../../orchestrator/sources/intake/open-link.ts';
import { recogniseLink } from '../../orchestrator/sources/intake/recognise-link.ts';
import { fileNotSupported } from '../../orchestrator/sources/intake/refused-file.ts';
import { safeFetch } from '../../orchestrator/sources/intake/safe-fetch.ts';
import type { SafeFetch } from '../../orchestrator/sources/intake/safe-fetch.ts';

const DECK_FILE = 'deck.json';

export type IntakeInput = { link: string } | { filename: string; bytes: Uint8Array };

export interface TakeInOptions {
  // An empty or missing folder. Nothing is written anywhere else.
  outputDir: string;
  // Only for GitHub's own interface; other links go through safeFetch.
  fetch: typeof fetch;
  signal?: AbortSignal;
  // One short sentence for each step, when it starts.
  onProgress?: (sentence: string) => void;
  now?: () => Date;
  // For tests, which reach no network.
  safeFetch?: SafeFetch;
  readRepository?: ReadRepository;
}

// Gathers the passages that explain a repository.
export type ReadRepository = (
  repository: Omit<RepositoryToRead, 'kind'>,
  options: { fetch: typeof fetch; token: null; now: () => Date },
) => Promise<SourceMaterial>;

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
    const opened = await openLink(link, { safeFetch: options.safeFetch ?? safeFetch, fetch: options.fetch, signal: options.signal });
    switch (opened.kind) {
      case 'choose':
        return { status: 'choose', notebooks: opened.notebooks, mayBeMore: opened.mayBeMore };
      case 'repository':
        return await readRepositoryGiven(opened, options);
      case 'file':
        return await readFileGiven(opened, options);
    }
  } catch (error) {
    if (error instanceof IntakeError) {
      return { status: 'refused', code: error.code, message: error.message };
    }
    if (error instanceof GitHubError) {
      return { status: 'refused', code: 'github_refused', message: githubSentence(error) };
    }
    throw error;
  }
}

// The GitHub reader's own sentences advise a token, which a person who pastes a link cannot give.
function githubSentence(error: GitHubError): string {
  switch (error.code) {
    case 'repository_not_found':
    case 'access_refused':
      return 'GitHub does not show that to everyone, or it does not exist. Check that the link opens in a browser window where you are not signed in.';
    case 'allowance_used_up':
    case 'allowance_too_small':
    case 'blocked_for_now':
      return 'GitHub takes only so many requests an hour from us, and they are used up. Try again in an hour, or download the file and drop it here.';
    default:
      return error.message;
  }
}

async function readRepositoryGiven(repository: RepositoryToRead, options: TakeInOptions): Promise<IntakeResult> {
  if (options.readRepository === undefined) {
    throw new IntakeError('link_not_supported', 'A whole repository cannot be explained yet. Use the link of one file in it, such as its README.');
  }
  options.onProgress?.('Reading the repository');
  const { kind: _kind, ...name } = repository;
  // No token, so that a link can never reach a private repository.
  const material = await options.readRepository(name, { fetch: options.fetch, token: null, now: options.now ?? (() => new Date()) });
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
  const deckFormat = await sniffDeckFormat(file.bytes, file.filename);
  if (deckFormat !== null) {
    return readDeckGiven(file, deckFormat, options);
  }
  const format = await documentFormat(file.bytes, file.filename, file.contentType);
  if (format === null) {
    throw fileNotSupported(file.filename);
  }
  return readDocumentGiven(file, format, options);
}

async function readDocumentGiven(file: GivenFile, format: DocumentFormat, options: TakeInOptions): Promise<IntakeResult> {
  options.onProgress?.(format === 'html' ? 'Reading the page' : 'Reading the document');
  const readAt = (options.now ?? (() => new Date()))().toISOString();
  const origin = { filename: file.filename, readAt, ...(file.url === undefined ? {} : { url: file.url }) };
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
    leftOut: material.gaps.map((gap) => gap.reason),
  };
}

// A reader's refusal as a sentence for the person who gave the file.
function asIntakeError(error: unknown, format: DocumentFormat | DeckFormat): unknown {
  if (!(error instanceof DeckReadError)) {
    return error;
  }
  if (error.code === 'nothing_to_show' && format === 'html') {
    return new IntakeError('nothing_to_read', 'No text was found on that page. Some pages show their text only after running a program, which is not done here. Save the page as a PDF and drop it here.');
  }
  if (format === 'docx' && error.code !== 'nothing_to_show') {
    return new IntakeError('unreadable_file', 'That Word file is damaged or too large to read. Open it in Word, save a copy, and use the copy.');
  }
  return new IntakeError('unreadable_file', `That file cannot be read: ${printableSentence(error.message)}.`);
}
