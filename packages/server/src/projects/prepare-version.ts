// Everything that can be checked about a deck and plan before the database is involved, and
// the exact texts and hashes that will be stored. Reads nothing from disk.
import { z } from 'zod';
import { parseDeck } from '../../../contracts/src/deck.ts';
import type { Deck } from '../../../contracts/src/deck.ts';
import { LONG_TEXT, quoted } from '../../../contracts/src/printable-text.ts';
import { parseVideoPlan } from '../../../contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../contracts/src/video-plan.ts';
import { checkDeckFiles, deckFileReferences, pptxSourceSha256 } from './deck-files.ts';
import type { LocalFile } from './deck-files.ts';
import { documentText, documentTextBytes, sha256Hex, withoutFactCheck } from './document-text.ts';
import { MAX_NESTING, isNestedTooDeeply } from './json-nesting.ts';
import type { ProjectRefusal, ProjectRefusalCode } from './refusals.ts';

export const MAX_DOCUMENT_BYTES = 50_000_000;
export const MAX_FILES = 2_000;
export const MAX_FILE_BYTES = 2_000_000_000;
// The largest number PostgreSQL's integer type holds.
const MAX_PLAN_REVISION = 2_147_483_647;

export interface PreparedVersion {
  deckText: string;
  deckSha256: string;
  deckId: string;
  // The hash of the PowerPoint file the deck was read from; null when it was not read from one.
  sourceSha256: string | null;
  // The plan's three values are null together, when there is no plan yet.
  planText: string | null;
  planSha256: string | null;
  planRevision: number | null;
  // The files the deck refers to, each once.
  files: LocalFile[];
}

type PreparedPlan = Pick<PreparedVersion, 'planText' | 'planSha256' | 'planRevision'>;
const NO_PLAN: PreparedPlan = { planText: null, planSha256: null, planRevision: null };

export interface VersionInput {
  deckJson: unknown;
  planJson: unknown | null;
  // What the job folder holds. Files the deck does not name are left out.
  files: LocalFile[];
}

export type PrepareResult = { status: 'ready'; prepared: PreparedVersion } | { status: 'refused'; refusal: ProjectRefusal };

// Thrown to stop at the first problem; refusingWith turns it into a result.
export class Refused extends Error {
  readonly refusal: ProjectRefusal;

  constructor(code: ProjectRefusalCode, message: string) {
    super(message);
    this.refusal = { code, message };
  }
}

export function prepareVersion(input: VersionInput): PrepareResult {
  return refusingWith(() => prepare(input));
}

// A saved version with another plan. Its deck was checked when it was saved, and its files are
// stored, so neither is asked for again.
export function prepareNextPlan(saved: Pick<PreparedVersion, 'deckText' | 'deckSha256' | 'deckId' | 'sourceSha256'>, planJson: unknown): PrepareResult {
  const { deckText, deckSha256, deckId, sourceSha256 } = saved;
  return refusingWith(() => ({ deckText, deckSha256, deckId, sourceSha256, ...preparePlan(planJson, deckId), files: [] }));
}

// The JSON text that is kept with an edited version: the edits as they came, and the one option
// that also decides their result.
export function prepareEditRequest(edits: unknown, reassemble: boolean): { status: 'ready'; text: string } | { status: 'refused'; refusal: ProjectRefusal } {
  const result = refusingWith(() => {
    readDocument('The edit', edits, (json) => json); // Only for its checks: the rules of editing read it.
    return boundedText('The edit', { edits, reassemble });
  });
  return result.status === 'refused' ? result : { status: 'ready', text: result.prepared };
}

export function refusingWith<T>(work: () => T): { status: 'ready'; prepared: T } | { status: 'refused'; refusal: ProjectRefusal } {
  try {
    return { status: 'ready', prepared: work() };
  } catch (error) {
    if (error instanceof Refused) {
      return { status: 'refused', refusal: error.refusal };
    }
    throw error;
  }
}

function prepare({ deckJson, planJson, files }: VersionInput): PreparedVersion {
  const deck = readDocument('deck.json', deckJson, parseDeck);
  refuseNul('deck.json', [deck.id]);
  const plan = planJson === null ? NO_PLAN : preparePlan(planJson, deck.id);
  const deckFiles = chooseDeckFiles(deck, files);
  const deckText = boundedText('deck.json', deckJson);
  const sourceSha256 = pptxSourceSha256(deck.source);
  return { deckText, deckSha256: sha256Hex(deckText), deckId: deck.id, sourceSha256, ...plan, files: deckFiles };
}

function preparePlan(planJson: unknown, deckId: string): PreparedPlan {
  const plan = readDocument('plan.json', planJson, parseVideoPlan);
  checkPlan(plan, deckId);
  // The fact check is kept as a record of its own, so the saved plan holds null in its place.
  const planText = boundedText('plan.json', withoutFactCheck(planJson));
  return { planText, planSha256: sha256Hex(planText), planRevision: plan.revision };
}

export function readDocument<T>(fileName: string, json: unknown, parse: (raw: unknown) => T): T {
  // First, because parsing and writing JSON both go one call deeper for each level.
  if (isNestedTooDeeply(json)) {
    throw new Refused('invalid_document', `${fileName} is nested more than ${MAX_NESTING} levels deep, so it cannot be saved.`);
  }
  if (!isObject(json)) {
    throw new Refused('invalid_document', `${fileName} does not hold a JSON object, so it cannot be saved.`);
  }
  try {
    return parse(json);
  } catch (error) {
    const place = error instanceof z.ZodError ? error.issues[0].path.join('.') : 'schema_version';
    throw new Refused('invalid_document', `${fileName} does not have the expected shape; the first problem is at ${quoted(place, LONG_TEXT)}.`);
  }
}

function isObject(json: unknown): boolean {
  return typeof json === 'object' && json !== null && !Array.isArray(json);
}

function checkPlan(plan: VideoPlan, deckId: string): void {
  if (plan.deck_id !== deckId) {
    throw new Refused('plan_for_other_deck', `plan.json was made from deck ${quoted(plan.deck_id)}, but deck.json is deck ${quoted(deckId)}.`);
  }
  refuseNul('plan.json', plan.scenes.map((scene) => scene.id));
  if (plan.revision < 0 || plan.revision > MAX_PLAN_REVISION) {
    throw new Refused('invalid_document', `plan.json has the revision ${plan.revision}, which is not a usable number.`);
  }
}

// These ids go into `text` columns, and PostgreSQL's text cannot hold the character U+0000.
function refuseNul(fileName: string, ids: string[]): void {
  const badId = ids.find((id) => id.includes('\0'));
  if (badId !== undefined) {
    throw new Refused('invalid_document', `${fileName} has the id ${quoted(badId)}, which holds a NUL character.`);
  }
}

function chooseDeckFiles(deck: Deck, files: LocalFile[]): LocalFile[] {
  const references = deckFileReferences(deck);
  if (references.length > MAX_FILES) {
    throw new Refused('too_many_files', `deck.json names ${references.length} files; at most ${MAX_FILES} can be saved.`);
  }
  const refusal = checkDeckFiles(references, files);
  if (refusal !== null) {
    throw new Refused(refusal.code, refusal.message);
  }
  const neededPaths = new Set(references.map((reference) => reference.path));
  const deckFiles = files.filter((file) => neededPaths.has(file.path));
  const tooLarge = deckFiles.find((file) => file.sizeBytes > MAX_FILE_BYTES);
  if (tooLarge !== undefined) {
    throw new Refused('too_large', `The file ${quoted(tooLarge.path, LONG_TEXT)} is larger than 2 GB, so it cannot be saved.`);
  }
  return deckFiles;
}

function boundedText(fileName: string, json: unknown): string {
  if (documentTextBytes(json, MAX_DOCUMENT_BYTES) > MAX_DOCUMENT_BYTES) {
    throw new Refused('too_large', `${fileName} would be larger than 50 MB when saved, so it cannot be saved.`);
  }
  return documentText(json);
}
