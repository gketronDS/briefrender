// Reads the two files the `facts` command compares. Either may be hostile: its size is checked
// before it is parsed, and what cannot be used becomes one plain sentence.
import { join } from 'node:path';
import { printableSentence, quoted } from '../../../packages/contracts/src/printable-text.ts';
import { parseRepositoryEvidence, RepositoryEvidenceError } from '../../../packages/contracts/src/repository-evidence.ts';
import type { RepositoryEvidence } from '../../../packages/contracts/src/repository-evidence.ts';
import { parseDeckFacts } from '../../media-executor/src/deck-writer/deck-facts.ts';
import type { DeckFacts } from '../../media-executor/src/deck-writer/deck-facts.ts';
import { readFileSafely } from '../../media-executor/src/deck-writer/safe-file.ts';
import type { FileReading } from '../../media-executor/src/deck-writer/safe-file.ts';
import { MAX_EVIDENCE_BYTES } from '../../orchestrator/sources/github/evidence-budget.ts';
import { EVIDENCE_FILE } from './collect-command.ts';
import { DECK_FACTS_FILE } from './deck-command.ts';
import { firstProblem } from './input-problem.ts';

const BYTES_PER_MB = 1_000_000;

export interface FactsInputIssue {
  code: 'file_unreadable' | 'file_too_large' | 'file_invalid';
  message: string;
}

type Reading<T> = { value: T } | { issue: FactsInputIssue };

interface InputFile<T> {
  name: string;
  maxMegabytes: number;
  writtenBy: string;
  // Completes "it is not ...".
  kind: string;
  parse: (raw: unknown) => T;
}

const FACT_RECORD: InputFile<DeckFacts> = {
  name: DECK_FACTS_FILE,
  maxMegabytes: 2,
  writtenBy: 'deck',
  kind: 'a fact record',
  parse: parseDeckFacts,
};

const EVIDENCE: InputFile<RepositoryEvidence> = {
  name: EVIDENCE_FILE,
  // `collect` measures the bytes it is about to write and writes no larger file.
  maxMegabytes: MAX_EVIDENCE_BYTES / BYTES_PER_MB,
  writtenBy: 'collect',
  kind: 'a repository evidence file',
  parse: parseRepositoryEvidence,
};

export async function readFactsInputs(folder: string): Promise<{ deckFacts: DeckFacts; evidence: RepositoryEvidence } | { issue: FactsInputIssue }> {
  const factRecord = await readInput(folder, FACT_RECORD);
  if ('issue' in factRecord) {
    return factRecord;
  }
  const deckFacts = factRecord.value;
  const repeatedId = findRepeatedFactId(deckFacts);
  if (repeatedId !== null) {
    return refusal('file_invalid', join(folder, DECK_FACTS_FILE), `it defines the fact ${quoted(repeatedId)} more than once.`);
  }
  // Its own reader already refuses a pull request number that is listed twice.
  const evidence = await readInput(folder, EVIDENCE);
  return 'issue' in evidence ? evidence : { deckFacts, evidence: evidence.value };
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
    return { value: file.parse(JSON.parse(text)) };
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
  if (error instanceof RepositoryEvidenceError) {
    // A whole sentence of its own, continued here after a colon.
    const sentence = printableSentence(error.message);
    return sentence.charAt(0).toLowerCase() + sentence.slice(1);
  }
  return `it is not ${kind} (${firstProblem(error)}).`;
}

function findRepeatedFactId({ facts }: DeckFacts): string | null {
  const seenIds = new Set<string>();
  for (const { id } of facts) {
    if (seenIds.has(id)) {
      return id;
    }
    seenIds.add(id);
  }
  return null;
}
