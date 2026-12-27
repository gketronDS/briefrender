// Reads the two files the `facts` command compares; `draft` reads one of them. Either may be hostile: its size is checked
// before it is parsed, and what cannot be used becomes one plain sentence.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import type { Fact } from '../../../packages/contracts/src/brief.ts';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import { FactListSchema } from '../../../packages/contracts/src/drawn-deck.ts';
import { printableSentence, quoted } from '../../../packages/contracts/src/printable-text.ts';
import { parseRepositoryEvidence, RepositoryEvidenceError } from '../../../packages/contracts/src/repository-evidence.ts';
import type { RepositoryEvidence } from '../../../packages/contracts/src/repository-evidence.ts';
import { readFileSafely } from '../../media-executor/src/brief-deck/safe-file.ts';
import type { FileReading } from '../../media-executor/src/brief-deck/safe-file.ts';
import { MAX_EVIDENCE_BYTES } from '../../orchestrator/sources/github/evidence-budget.ts';
import { EVIDENCE_FILE } from './collect-command.ts';
import { firstProblem } from './input-problem.ts';

const BYTES_PER_MB = 1_000_000;
const DECK_FILE = 'deck.json';

export interface FactsInputIssue {
  code: 'file_unreadable' | 'file_too_large' | 'file_invalid';
  message: string;
}

// The facts of a brief, as the `brief` command keeps them in deck.json.
export interface DeckFactRecord {
  facts: Fact[];
  // The sha256 of the brief the deck was made from, and of deck.json as it was read.
  briefSha256: string;
  deckSha256: string;
}

type Reading<T> = { value: T } | { issue: FactsInputIssue };

interface InputFile<T> {
  name: string;
  maxMegabytes: number;
  writtenBy: string;
  // Completes "it is not ...".
  kind: string;
  parse: (raw: unknown, bytes: Uint8Array) => T;
}

// A deck that `decompose` made from a PowerPoint file names no facts, so there is nothing to compare.
class NoFactsError extends Error {}

const DECK: InputFile<DeckFactRecord> = {
  name: DECK_FILE,
  // A brief has at most 1 MB, and its deck.json repeats little of it.
  maxMegabytes: 5,
  writtenBy: 'brief',
  kind: 'a deck made from a brief',
  parse: readFactRecord,
};

const BriefSourceSchema = z.looseObject({ facts: FactListSchema, sha256: z.string().regex(/^[0-9a-f]{64}$/) });

function readFactRecord(raw: unknown, bytes: Uint8Array): DeckFactRecord {
  const { source } = parseDeck(raw);
  if (source.facts === undefined) {
    throw new NoFactsError();
  }
  const { facts, sha256 } = BriefSourceSchema.parse(source);
  return { facts, briefSha256: sha256, deckSha256: createHash('sha256').update(bytes).digest('hex') };
}

const EVIDENCE: InputFile<RepositoryEvidence> = {
  name: EVIDENCE_FILE,
  // `collect` measures the bytes it is about to write and writes no larger file.
  maxMegabytes: MAX_EVIDENCE_BYTES / BYTES_PER_MB,
  writtenBy: 'collect',
  kind: 'a repository evidence file',
  parse: parseRepositoryEvidence,
};

export async function readFactsInputs(folder: string): Promise<{ deck: DeckFactRecord; evidence: RepositoryEvidence } | { issue: FactsInputIssue }> {
  const deckReading = await readInput(folder, DECK);
  if ('issue' in deckReading) {
    return deckReading;
  }
  const deck = deckReading.value;
  const repeatedId = findRepeatedFactId(deck.facts);
  if (repeatedId !== null) {
    return refusal('file_invalid', join(folder, DECK_FILE), `it defines the fact ${quoted(repeatedId)} more than once.`);
  }
  const evidence = await readEvidenceFile(folder);
  return 'issue' in evidence ? evidence : { deck, evidence: evidence.value };
}

// What `collect` wrote into the folder. Its own reader already refuses a pull request number that
// is listed twice.
export function readEvidenceFile(folder: string): Promise<Reading<RepositoryEvidence>> {
  return readInput(folder, EVIDENCE);
}

function refusal(code: FactsInputIssue['code'], path: string, problem: string): { issue: FactsInputIssue } {
  return { issue: { code, message: `Cannot read ${path}: ${problem}` } };
}

async function readInput<T>(folder: string, file: InputFile<T>): Promise<Reading<T>> {
  const path = join(folder, file.name);
  const reading = await readFileSafely(path, { maxBytes: file.maxMegabytes * BYTES_PER_MB });
  if (reading.status === 'failed') {
    const code = reading.reason === 'too_large' ? 'file_too_large' : 'file_unreadable';
    return refusal(code, path, describeFailure(reading.reason, file));
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(reading.bytes);
    return { value: file.parse(JSON.parse(text), reading.bytes) };
  } catch (error) {
    // Every error counts, not only a schema's: extreme nesting ends in a RangeError.
    return refusal('file_invalid', path, describeInvalid(error, file.kind));
  }
}

type FailureReason = Extract<FileReading, { status: 'failed' }>['reason'];

function describeFailure(reason: FailureReason, { maxMegabytes, writtenBy }: InputFile<unknown>): string {
  if (reason === 'too_large') {
    return `it is larger than ${maxMegabytes} MB.`;
  }
  if (reason === 'not_a_file') {
    return 'it is not an ordinary file.';
  }
  return reason.errorCode === 'ENOENT' ? `it does not exist; the ${writtenBy} command writes it.` : `it cannot be opened (${reason.errorCode}).`;
}

function describeInvalid(error: unknown, kind: string): string {
  if (error instanceof NoFactsError) {
    return 'its deck names no facts; only a deck that the brief command made has them.';
  }
  if (error instanceof RepositoryEvidenceError) {
    // A whole sentence of its own, continued here after a colon.
    const sentence = printableSentence(error.message);
    return sentence.charAt(0).toLowerCase() + sentence.slice(1);
  }
  return `it is not ${kind} (${firstProblem(error)}).`;
}

function findRepeatedFactId(facts: Fact[]): string | null {
  const seenIds = new Set<string>();
  for (const { id } of facts) {
    if (seenIds.has(id)) {
      return id;
    }
    seenIds.add(id);
  }
  return null;
}
