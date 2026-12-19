// Access to the committed parity fixtures: small synthetic decks and, for each,
// the Deck JSON the Python reference decomposer produced from exactly those bytes.
// Tasks 4 to 7 compare the TypeScript decomposer's output with these files.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseDeck } from '../../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../../packages/contracts/src/deck.ts';

export const FIXTURE_DECK_NAMES = ['basic-shapes', 'charts', 'groups-and-pictures', 'real-world-quirks'] as const;

export type FixtureDeckName = (typeof FIXTURE_DECK_NAMES)[number];

// apps/media-executor/fixtures/decks, as an absolute path (this file is in src/testing).
export const FIXTURE_DECKS_DIR: string = fileURLToPath(new URL('../../fixtures/decks/', import.meta.url));

export function fixtureDeckPath(name: FixtureDeckName): string {
  return `${FIXTURE_DECKS_DIR}${name}.pptx`;
}

function referenceDeckJsonPath(name: FixtureDeckName): string {
  return `${FIXTURE_DECKS_DIR}${name}.deck.json`;
}

// The fixture deck's bytes, exactly as committed (the deck id is a hash of them).
export async function readFixtureDeck(name: FixtureDeckName): Promise<Uint8Array> {
  const fileBuffer = await readFile(fixtureDeckPath(name));
  return new Uint8Array(fileBuffer);
}

// The reference JSON as parsed from disk, with no schema defaults applied.
export async function readReferenceDeckJson(name: FixtureDeckName): Promise<unknown> {
  const jsonText = await readFile(referenceDeckJsonPath(name), 'utf8');
  return JSON.parse(jsonText) as unknown;
}

// The reference JSON read through the Deck contract.
export async function readReferenceDeck(name: FixtureDeckName): Promise<Deck> {
  const raw = await readReferenceDeckJson(name);
  return parseDeck(raw);
}
