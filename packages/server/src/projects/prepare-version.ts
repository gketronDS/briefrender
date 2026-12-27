// Everything that can be checked about a deck and plan before the database is involved, and
// the exact texts and hashes that will be stored. Reads nothing from disk.
import { z } from 'zod';
import { parseDeck } from '../../../contracts/src/deck.ts';
import type { Deck } from '../../../contracts/src/deck.ts';
import { parseVideoPlan } from '../../../contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../contracts/src/video-plan.ts';
import { checkDeckFiles, deckFileReferences } from './deck-files.ts';
import type { LocalFile } from './deck-files.ts';
import { documentText, documentTextBytes, sha256Hex, withoutFactCheck } from './document-text.ts';
import { MAX_NESTING, isNestedTooDeeply } from './json-nesting.ts';
import { printable } from './refusals.ts';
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
  // The plan's three values are null together, when there is no plan yet.
  planText: string | null;
  planSha256: string | null;
  planRevision: number | null;
  // The files the deck refers to, each once.
  files: LocalFile[];
}

export interface VersionInput {
  deckJson: unknown;
  planJson: unknown | null;
  // What the job folder holds. Files the deck does not name are left out.
  files: LocalFile[];
}

export type PrepareResult = { status: 'ready'; prepared: PreparedVersion } | { status: 'refused'; refusal: ProjectRefusal };

// Thrown inside this file to stop at the first problem; prepareVersion turns it into a result.
class Refused extends Error {
  readonly refusal: ProjectRefusal;

  constructor(code: ProjectRefusalCode, message: string) {
    super(message);
    this.refusal = { code, message };
  }
}

export function prepareVersion(input: VersionInput): PrepareResult {
  try {
    return { status: 'ready', prepared: prepare(input) };
  } catch (error) {
    if (error instanceof Refused) {
      return { status: 'refused', refusal: error.refusal };
    }
    throw error;
  }
}

function prepare({ deckJson, planJson, files }: VersionInput): PreparedVersion {
  const deck = readDocument('deck.json', deckJson, parseDeck);
  const plan = planJson === null ? null : readDocument('plan.json', planJson, parseVideoPlan);
  refuseNul('deck.json', [deck.id]);
  if (plan !== null) {
    checkPlan(plan, deck);
  }
  const deckFiles = chooseDeckFiles(deck, files);
  const deckText = boundedText('deck.json', deckJson);
  // The fact check is kept as a record of its own, so the saved plan holds null in its place.
  const planText = planJson === null ? null : boundedText('plan.json', withoutFactCheck(planJson));
  return {
    deckText,
    deckSha256: sha256Hex(deckText),
    deckId: deck.id,
    planText,
    planSha256: planText === null ? null : sha256Hex(planText),
    planRevision: plan === null ? null : plan.revision,
    files: deckFiles,
  };
}

function readDocument<T>(fileName: string, json: unknown, parse: (raw: unknown) => T): T {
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
    throw new Refused('invalid_document', `${fileName} does not have the expected shape; the first problem is at ${printable(place)}.`);
  }
}

function isObject(json: unknown): boolean {
  return typeof json === 'object' && json !== null && !Array.isArray(json);
}

function checkPlan(plan: VideoPlan, deck: Deck): void {
  if (plan.deck_id !== deck.id) {
    throw new Refused('plan_for_other_deck', `plan.json was made from deck ${printable(plan.deck_id)}, but deck.json is deck ${printable(deck.id)}.`);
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
    throw new Refused('invalid_document', `${fileName} has the id ${printable(badId)}, which holds a NUL character.`);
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
    throw new Refused('too_large', `The file ${printable(tooLarge.path)} is larger than 2 GB, so it cannot be saved.`);
  }
  return deckFiles;
}

function boundedText(fileName: string, json: unknown): string {
  if (documentTextBytes(json, MAX_DOCUMENT_BYTES) > MAX_DOCUMENT_BYTES) {
    throw new Refused('too_large', `${fileName} would be larger than 50 MB when saved, so it cannot be saved.`);
  }
  return documentText(json);
}
