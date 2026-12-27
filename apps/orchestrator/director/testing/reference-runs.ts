// Access to the recorded reference runs: what the Python pipeline sent to its model gateway,
// what it was answered, and the annotated deck and VideoPlan it produced. Later parity tests
// replay these files. See apps/orchestrator/fixtures/reference/README.md.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseDeck } from '../../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../../packages/contracts/src/deck.ts';
import { FIXTURE_DECKS_DIR } from '../../../media-executor/src/testing/fixture-decks.ts';
import type { FixtureDeckName } from '../../../media-executor/src/testing/fixture-decks.ts';
import { runInTodaysWords } from './todays-wording.ts';

export const REFERENCE_SCENARIOS = ['standard', 'messy', 'fallback'] as const;
export type ReferenceScenario = (typeof REFERENCE_SCENARIOS)[number];

export interface ReferenceCall {
  stage: 'annotate' | 'outline' | 'narration';
  method: 'complete' | 'structured';
  schema: 'OutlineResponse' | 'NarrationResponse' | null;
  // Exactly what the reference passed to its gateway, before the gateway appended the schema text.
  prompt: string;
  // The reply of a 'complete' call.
  reply_text: string | null;
  // The reply of a 'structured' call: the reply model's model_dump(mode="json").
  reply: unknown;
}

export interface ReferenceRun {
  origin: string;
  deck: FixtureDeckName;
  scenario: ReferenceScenario;
  job_id: string;
  calls: ReferenceCall[];
  annotated_deck: unknown;
  video_plan: unknown;
}

// A result of one of the reference's own functions for one input.
export interface FunctionCase {
  function: string;
  input: unknown;
  output: unknown;
}

// A result of a Python built-in (repr, round, str.split, ...) for one input.
export interface PythonTextCase {
  function: string;
  input: unknown;
  output: unknown;
}

// apps/orchestrator/fixtures/reference/, as an absolute path (this file is in director/testing).
const REFERENCE_DIR: string = fileURLToPath(new URL('../../fixtures/reference/', import.meta.url));

// The loaders below cast with `as`: the files are trusted test data written by the recording
// script, so their shape is not validated here.
async function readJsonFile(path: string): Promise<unknown> {
  const jsonText = await readFile(path, 'utf8');
  return JSON.parse(jsonText) as unknown;
}

// The run exactly as the file holds it, with the first version of every prompt's words.
export async function readRecordedRun(deck: FixtureDeckName, scenario: ReferenceScenario): Promise<ReferenceRun> {
  const run = await readJsonFile(`${REFERENCE_DIR}${deck}.${scenario}.json`);
  return run as ReferenceRun;
}

// The run as parity tests use it: the recorded values in today's words (todays-wording.ts).
export async function readReferenceRun(deck: FixtureDeckName, scenario: ReferenceScenario): Promise<ReferenceRun> {
  return runInTodaysWords(await readRecordedRun(deck, scenario));
}

// The deck the reference started from, read through the Deck contract.
export async function readInputDeck(deck: FixtureDeckName): Promise<Deck> {
  const raw = await readJsonFile(`${FIXTURE_DECKS_DIR}${deck}.deck.json`);
  return parseDeck(raw);
}

export async function readFunctionCases(): Promise<FunctionCase[]> {
  const cases = await readJsonFile(`${REFERENCE_DIR}function-cases.json`);
  return cases as FunctionCase[];
}

export async function readPythonTextCases(): Promise<PythonTextCase[]> {
  const cases = await readJsonFile(`${REFERENCE_DIR}python-text-cases.json`);
  return cases as PythonTextCase[];
}
