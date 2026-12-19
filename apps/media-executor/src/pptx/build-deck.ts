// A .pptx deck to a Deck: one unit per slide, one element per shape the
// reference keeps, as `PptxDecomposer.decompose` builds it (dp:191-252).
// Slide images (`units[].background`) are a separate stage and stay null here.
import type { Document, Element } from '@xmldom/xmldom';
import { DeckSchema } from '../../../../packages/contracts/src/deck.ts';
import type { Deck, SkippedShape } from '../../../../packages/contracts/src/deck.ts';
import { DeckReadError } from '../errors.ts';
import type { DeckReadErrorCode } from '../errors.ts';
import { sha256Hex, storeAsset } from './assets.ts';
import { placeholderOf, placeholderType, shapeTreeOf, topLevelShapes } from './geometry.ts';
import { readPresentation } from './presentation.ts';
import { readRelationships, RELATIONSHIP_TYPES } from './relationships.ts';
import type { Relationship } from './relationships.ts';
import { elementForShape, shapeText } from './shapes.ts';
import type { ElementInput, PendingAsset, SlideContext } from './shapes.ts';
import { parseXmlPart } from './xml.ts';
import { openPptxPackage } from './zip.ts';
import type { PptxPackage } from './zip.ts';

export interface BuildDeckOptions {
  // Extracted pictures go to `<outputDir>/assets/`.
  outputDir: string;
}

export interface BuiltDeck {
  deck: Deck;
  // The slide size in EMU, or null when the deck does not say (Task 6 needs it).
  slideWidthEmu: number | null;
  slideHeightEmu: number | null;
}

// The problems with a single shape that leave that shape out of the deck.
// Anything else (too_large, a bad zip, a bad slide) still refuses the whole deck.
const SKIPPABLE_SHAPE_ERROR_CODES: ReadonlySet<DeckReadErrorCode> = new Set([
  'invalid_xml',
  'missing_part',
  'unsupported_chart',
  'unsupported_content',
  'unembedded_picture',
]);

interface UnitInput {
  id: string;
  index: number;
  kind: 'slide';
  element_ids: string[];
  text_context: string;
  speaker_notes: string;
}

export async function buildDeck(pptxBytes: Uint8Array, filename: string, options: BuildDeckOptions): Promise<BuiltDeck> {
  const pkg = await openPptxPackage(pptxBytes);
  const fileSha = sha256Hex(pptxBytes);
  const presentation = readPresentation(pkg);

  const units: UnitInput[] = [];
  const elements = new Map<string, ElementInput>();
  // Shared by every slide: the deck-wide limit on chart data points, and the
  // pictures to write once the whole deck is known to be good.
  const chartPoints = { declaredSoFar: 0 };
  const assetsToWrite = new Map<string, PendingAsset>();
  // The shapes left out because they could not be read, in slide then shape order.
  const skippedShapes: SkippedShape[] = [];

  // Slides are read one after another: element ids and the chart total
  // depend on the order.
  for (const [slideIndex, slidePartName] of presentation.slidePartNames.entries()) {
    const slideNumber = slideIndex + 1;
    const relationships = presentRelationships(pkg, slidePartName);
    const context: SlideContext = {
      pkg,
      slideNumber,
      relationshipsById: relationshipsById(relationships),
      placeholderParents: placeholderParentsLoader(pkg, slideNumber, relationships),
      // The reference uses `int(prs.slide_width or 0)`: an unknown size is 0.
      slideWidthEmu: presentation.slideWidthEmu ?? 0,
      slideHeightEmu: presentation.slideHeightEmu ?? 0,
      assetsToWrite,
      chartPoints,
    };
    const unit = readSlide(pkg, slidePartName, context, relationships, elements, skippedShapes);
    units.push(unit);
  }

  const deck = DeckSchema.parse({
    id: `deck_${fileSha.slice(0, 16)}`,
    source: sourceOf(filename, fileSha, skippedShapes),
    units,
    elements: Object.fromEntries(elements),
  });

  // Only now, with every slide read and checked and the Deck parsed, does
  // anything touch the output folder.
  await writeAssets(options.outputDir, assetsToWrite);
  return { deck, slideWidthEmu: presentation.slideWidthEmu, slideHeightEmu: presentation.slideHeightEmu };
}

// `skipped_shapes` is written only when a shape was skipped, so a deck that
// was read in full has the same `source` as the Python reference writes.
function sourceOf(filename: string, fileSha: string, skippedShapes: SkippedShape[]): Record<string, unknown> {
  const source: Record<string, unknown> = { format: 'pptx', filename, sha256: fileSha };
  if (skippedShapes.length > 0) {
    source.skipped_shapes = skippedShapes;
  }
  return source;
}

function readSlide(
  pkg: PptxPackage,
  slidePartName: string,
  context: SlideContext,
  relationships: Relationship[],
  elements: Map<string, ElementInput>,
  skippedShapes: SkippedShape[],
): UnitInput {
  const slide = parseXmlPart(pkg, slidePartName);
  const shapes = topLevelShapes(shapeTreeOf(slide, `slide ${context.slideNumber} (${slidePartName})`));

  const texts: string[] = [];
  const elementIds: string[] = [];
  // The shape index is 1-based and counts every shape, kept or not (dp:205).
  for (const [position, shape] of shapes.entries()) {
    const shapeIndex = position + 1;
    // text_context takes every text frame's non-empty text, whitespace-only
    // text included, before the shape is mapped (dp:206-207).
    if (shape.localName === 'sp') {
      const text = shapeText(shape);
      if (text !== '') {
        texts.push(text);
      }
    }
    const element = readShapeOrSkip(shape, shapeIndex, context, skippedShapes);
    if (element !== null) {
      elements.set(element.id, element);
      elementIds.push(element.id);
    }
  }

  return {
    id: `unit_${context.slideNumber}`,
    index: context.slideNumber,
    kind: 'slide',
    element_ids: elementIds,
    text_context: texts.join('\n'),
    speaker_notes: speakerNotes(pkg, context.slideNumber, relationships),
  };
}

// Maps one shape, or records why it was left out. This is the only place a
// shape-level error is caught. A skipped shape needs no cleanup: elementForShape
// adds to `assetsToWrite` and `chartPoints` only as its last step, after every
// check that can throw a skippable error, so a skipped shape has changed neither.
// Its index is still counted, so the ids and z_order of the other shapes stay put.
function readShapeOrSkip(
  shape: Element,
  shapeIndex: number,
  context: SlideContext,
  skippedShapes: SkippedShape[],
): ElementInput | null {
  try {
    return elementForShape(shape, shapeIndex, context);
  } catch (error) {
    const isSkippable = error instanceof DeckReadError && SKIPPABLE_SHAPE_ERROR_CODES.has(error.code);
    if (!isSkippable) {
      throw error;
    }
    skippedShapes.push({
      slide: context.slideNumber,
      shape_index: shapeIndex,
      code: error.code,
      reason: error.message,
    });
    return null;
  }
}

// One write per distinct picture, in the order the pictures were met.
async function writeAssets(outputDir: string, assetsToWrite: Map<string, PendingAsset>): Promise<void> {
  for (const asset of assetsToWrite.values()) {
    await storeAsset(outputDir, asset.bytes, asset.mediaType);
  }
}

// --- relationships ---------------------------------------------------------------

// python-pptx drops a relationship whose target part is not in the zip, so a
// missing part looks exactly like a missing relationship. External ones stay.
function presentRelationships(pkg: PptxPackage, partName: string): Relationship[] {
  return readRelationships(pkg, partName).filter(
    (relationship) => relationship.external || (relationship.target !== null && pkg.parts.has(relationship.target)),
  );
}

function relationshipsById(relationships: Relationship[]): Map<string, Relationship> {
  const byId = new Map<string, Relationship>();
  for (const relationship of relationships) {
    byId.set(relationship.id, relationship);
  }
  return byId;
}

// The one relationship of this type, as python-pptx's `part_related_by`
// requires: none is null here, more than one fails the deck as it does there.
function singleRelatedPartName(relationships: Relationship[], type: string, owner: string, what: string): string | null {
  const matching = relationships.filter((relationship) => relationship.type === type);
  if (matching.length > 1) {
    throw new DeckReadError('unsupported_content', `${owner} has more than one ${what}`);
  }
  const relationship = matching[0];
  if (relationship === undefined) {
    return null;
  }
  if (relationship.target === null) {
    throw new DeckReadError('missing_part', `${owner}: the ${what} is outside the deck`);
  }
  return relationship.target;
}

// Loads the slide's layout and that layout's master the first time a
// placeholder asks, then keeps them for the rest of the slide.
function placeholderParentsLoader(
  pkg: PptxPackage,
  slideNumber: number,
  slideRelationships: Relationship[],
): () => { layout: Document; master: Document } {
  let loaded: { layout: Document; master: Document } | null = null;
  return () => {
    if (loaded === null) {
      const owner = `slide ${slideNumber}`;
      const layoutPartName = requiredRelatedPartName(slideRelationships, RELATIONSHIP_TYPES.slideLayout, owner, 'slide layout');
      const layoutRelationships = presentRelationships(pkg, layoutPartName);
      const masterPartName = requiredRelatedPartName(layoutRelationships, RELATIONSHIP_TYPES.slideMaster, owner, 'slide master');
      loaded = { layout: parseXmlPart(pkg, layoutPartName), master: parseXmlPart(pkg, masterPartName) };
    }
    return loaded;
  };
}

function requiredRelatedPartName(relationships: Relationship[], type: string, owner: string, what: string): string {
  const partName = singleRelatedPartName(relationships, type, owner, what);
  if (partName === null) {
    throw new DeckReadError('missing_part', `Missing part: ${owner} has no ${what}`);
  }
  return partName;
}

// --- speaker notes -----------------------------------------------------------------

// The text of the notes slide's body placeholder (ppx:slide.py:138-160).
// No notes slide gives ''. A notes slide without a body placeholder is
// refused: the reference fails there too (`None.text`).
function speakerNotes(pkg: PptxPackage, slideNumber: number, slideRelationships: Relationship[]): string {
  const owner = `slide ${slideNumber}`;
  const notesPartName = singleRelatedPartName(slideRelationships, RELATIONSHIP_TYPES.notesSlide, owner, 'notes slide');
  if (notesPartName === null) {
    return '';
  }
  const notes = parseXmlPart(pkg, notesPartName);
  const bodyPlaceholder = withOwnerLabel(owner, () =>
    findBodyPlaceholder(shapeTreeOf(notes, `the notes slide of ${owner} (${notesPartName})`)),
  );
  if (bodyPlaceholder === null || bodyPlaceholder.localName !== 'sp') {
    throw new DeckReadError('unsupported_content', `${owner}: the notes slide has no body text placeholder`);
  }
  return shapeText(bodyPlaceholder);
}

function findBodyPlaceholder(spTree: Element): Element | null {
  for (const shape of topLevelShapes(spTree)) {
    const ph = placeholderOf(shape);
    if (ph !== null && placeholderType(ph) === 'body') {
      return shape;
    }
  }
  return null;
}

// Puts `slide N` in front of the message of a DeckReadError that does not
// name the slide yet, keeping the code and the original error as cause.
function withOwnerLabel<T>(owner: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof DeckReadError && !error.message.includes(owner)) {
      throw new DeckReadError(error.code, `${owner}: ${error.message}`, { cause: error });
    }
    throw error;
  }
}
