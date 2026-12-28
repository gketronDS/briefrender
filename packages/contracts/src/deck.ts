// The Deck contract: the document a deck decomposition produces.
// Mirrors the Python reference (shared_types/contract.py:47-115). JSON field names
// stay snake_case because they are the on-disk format; every object is "loose" so
// unknown keys from a newer writer survive a read and write (the reference's extra="allow").
import { z } from 'zod';
import { shownTexts } from './drawn-deck.ts';

export const CURRENT_SCHEMA_VERSION = 1;

// Position and size as fractions of the slide (0 to 1), not pixels.
export const BBoxSchema = z.looseObject({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });

export const AssetRefSchema = z.looseObject({
  sha256: z.string(),
  media_type: z.string(),
  // Relative to the folder that holds deck.json, for example `assets/<sha256>.png`.
  path: z.string().nullable().default(null),
  url: z.string().nullable().default(null),
});

export const EvidenceSpanSchema = z.looseObject({
  id: z.string(),
  kind: z.string(),
  text: z.string(),
  locator: z.record(z.string(), z.unknown()).default({}),
});

// Analysis has no required fields yet; it exists so later steps can add keys.
export const ElementAnalysisSchema = z.looseObject({});

// `kind` strings stay open (no enums) so new element kinds do not break old readers.
export const VisualElementSchema = z.looseObject({
  id: z.string(),
  kind: z.string(),
  bbox: BBoxSchema,
  z_order: z.number().int().default(0),
  source_ref: z.record(z.string(), z.unknown()).default({}),
  // Of the content as it was first written. An edit of deck.json does not update it.
  content_hash: z.string(),
  raster: AssetRefSchema.nullable().default(null),
  text: z.string().nullable().default(null),
  table: z.array(z.array(z.string())).nullable().default(null),
  native_chart: z.record(z.string(), z.unknown()).nullable().default(null),
  analysis: ElementAnalysisSchema.nullable().default(null),
  evidence: z.array(EvidenceSpanSchema).default([]),
  featurability: z.number().nullable().default(null),
  // The next three are written for a brief's slides, which have no picture and are drawn from
  // their elements. `role` says what the element is on its slide ('heading', 'point', 'chart').
  role: z.string().max(40).optional(),
  // The facts behind what the element shows: ids from the deck's `source.facts`.
  fact_ids: z.array(z.string().max(40)).max(20).optional(),
  // The small label above a code block: its language, or the file it is from.
  code_language: z.string().max(200).optional(),
  // Set by the readers of documents (PDF, notebook): narration may cite the element however
  // small it is. See source-gaps.ts.
  citable: z.boolean().optional(),
});

export const SourceUnitSchema = z.looseObject({
  id: z.string(),
  index: z.number().int(),
  kind: z.string(),
  background: AssetRefSchema.nullable().default(null),
  element_ids: z.array(z.string()).default([]),
  text_context: z.string().default(''),
  speaker_notes: z.string().default(''),
});

// It goes into the drawing instructions, so nothing but a colour is accepted.
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a colour written as #RRGGBB');

// How a brief's slides look. Stored once, for the whole deck.
export const DeckBrandSchema = z.looseObject({
  name: z.string().max(80),
  colors: z.looseObject({ background: hexColor, text: hexColor, accent: hexColor, muted: hexColor }),
  font_family: z.string().max(80),
  logo: AssetRefSchema.nullable().default(null),
});

export const DeckSchema = z.looseObject({
  schema_version: z.number().int().default(CURRENT_SCHEMA_VERSION),
  revision: z.number().int().default(0),
  id: z.string(),
  source: z.record(z.string(), z.unknown()),
  units: z.array(SourceUnitSchema),
  elements: z.record(z.string(), VisualElementSchema),
  // Absent for an uploaded deck, whose slides have pictures.
  brand: DeckBrandSchema.optional(),
});

export type BBox = z.output<typeof BBoxSchema>;
export type AssetRef = z.output<typeof AssetRefSchema>;
export type EvidenceSpan = z.output<typeof EvidenceSpanSchema>;
export type VisualElement = z.output<typeof VisualElementSchema>;
export type SourceUnit = z.output<typeof SourceUnitSchema>;
export type DeckBrand = z.output<typeof DeckBrandSchema>;
export type Deck = z.output<typeof DeckSchema>;

// Reads a Deck from parsed JSON. A missing schema_version means 1. A version above
// the current one is kept as given: unknown fields round-trip, so there is nothing
// to migrate (and at version 1 there are no migrations at all).
export function parseDeck(raw: unknown): Deck {
  checkSchemaVersion(raw);
  return withDerivedTextContext(DeckSchema.parse(raw));
}

// A drawn slide's text context is worked out from its elements on every read, never stored, so
// after an edit of an element's text the planner cannot be told the old one.
function withDerivedTextContext(deck: Deck): Deck {
  if (deck.brand === undefined) {
    return deck;
  }
  const units = deck.units.map((unit) => {
    if (unit.background !== null) {
      return unit;
    }
    const elements = unit.element_ids.flatMap((id) => (Object.hasOwn(deck.elements, id) ? [deck.elements[id] as VisualElement] : []));
    return { ...unit, text_context: elements.flatMap(shownTexts).join('\n') };
  });
  return { ...deck, units };
}

// Throws if the document declares a schema_version that is not an integer >= 1.
// A document with no schema_version passes (it means 1). Shared by every contract.
export function checkSchemaVersion(raw: unknown): void {
  const declaredVersion = isRecord(raw) ? raw.schema_version : undefined;
  if (declaredVersion === undefined) {
    return;
  }
  const isValidVersion = typeof declaredVersion === 'number' && Number.isInteger(declaredVersion) && declaredVersion >= 1;
  if (!isValidVersion) {
    throw new Error(`invalid schema_version ${JSON.stringify(declaredVersion)}: must be an integer >= 1`);
  }
}

// A shape the reader could not understand and left out of the deck. Loose like
// every other object here, so a field added by a later writer is kept.
export const SkippedShapeSchema = z.looseObject({
  // 1-based slide number.
  slide: z.number().int(),
  // 1-based; counts every top-level shape on the slide, kept or not.
  shape_index: z.number().int(),
  // The DeckReadError code, for example 'unsupported_chart'.
  code: z.string(),
  // A plain sentence that already starts with "slide N shape M: ".
  reason: z.string(),
});

export type SkippedShape = z.output<typeof SkippedShapeSchema>;

// The shapes the reader left out. A deck with no `source.skipped_shapes` has none.
// `source` is a free record, so the key is checked here, when it is read.
export function skippedShapes(deck: Deck): SkippedShape[] {
  const recorded = deck.source.skipped_shapes;
  if (recorded === undefined) {
    return [];
  }
  return z.array(SkippedShapeSchema).parse(recorded);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
