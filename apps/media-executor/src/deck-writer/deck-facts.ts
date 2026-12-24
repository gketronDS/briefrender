// deck-facts.json: which facts back which shape of a deck this code wrote, and the check that
// ties that record to the deck.json that `decompose` makes from the same file.
//
// The key is the shape id (`p:cNvPr@id` in the file), which `decompose` reports as
// `source_ref.shape_id`. An element's own id (`el_2_5`) is its position on the slide, so it
// moves when somebody adds, removes or reorders shapes; a shape id stays with its shape.
import { z } from 'zod';
import { FactSchema } from '../../../../packages/contracts/src/brief.ts';
import { quoted } from '../../../../packages/contracts/src/printable-text.ts';
import type { Deck, VisualElement } from '../../../../packages/contracts/src/deck.ts';

export const DECK_FACTS_FORMAT = 'briefrender-deck-facts/1';

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

const ShapeFactsSchema = z.strictObject({
  // 1-based, as in deck.json.
  slide_index: z.number().int().min(1),
  shape_id: z.number().int().min(1),
  // What the shape is: 'heading', 'point', 'chart_value' and so on.
  role: z.string().max(40),
  text: z.string().max(2_000),
  // Empty for a heading, a kicker or a subtitle: the brief cites no facts for them.
  fact_ids: z.array(z.string().max(40)).max(20),
});

export const DeckFactsSchema = z.strictObject({
  format: z.literal(DECK_FACTS_FORMAT),
  // Of the brief file and of the .pptx file, byte for byte.
  brief_sha256: sha256,
  deck_sha256: sha256,
  facts: z.array(FactSchema).max(200),
  shapes: z.array(ShapeFactsSchema).max(1_000),
});

export type ShapeFacts = z.output<typeof ShapeFactsSchema>;
export type DeckFacts = z.output<typeof DeckFactsSchema>;

// Throws a ZodError on anything that is not a deck-facts.json.
export function parseDeckFacts(raw: unknown): DeckFacts {
  return DeckFactsSchema.parse(raw);
}

export type LinkIssueCode =
  | 'deck_changed'
  | 'text_changed'
  | 'shape_missing'
  | 'unknown_shape'
  | 'undefined_fact'
  | 'duplicate_fact';

export interface LinkIssue {
  code: LinkIssueCode;
  message: string;
}

export type FactLinking =
  // Both maps have one entry for every element of the deck: the facts it cites (an empty list
  // for a text that cites none), and its role as the record gives it ('point', 'chart_value').
  | { status: 'linked'; factIdsByElementId: Map<string, string[]>; roleByElementId: Map<string, string> }
  | { status: 'refused'; issues: LinkIssue[] };

export function linkFactsToDeck(deck: Deck, deckFacts: DeckFacts): FactLinking {
  const issues: LinkIssue[] = [];
  // decompose records the hash of the .pptx it read. Any change to the file changes it, so it
  // is checked first, and the checks after it mostly say what the change was.
  if (deck.source.sha256 !== deckFacts.deck_sha256) {
    const message = 'deck.json was not made from the .pptx that deck-facts.json describes; run deck and decompose again.';
    issues.push({ code: 'deck_changed', message });
  }
  issues.push(...citationIssues(deckFacts));

  // Elements not matched yet. Each match removes its element, so none is used twice and the
  // ones left at the end are shapes this code did not write.
  const unmatched = new Map<string, VisualElement>(Object.entries(deck.elements));
  const elementIdsByShape = indexByShape(unmatched);
  const factIdsByElementId = new Map<string, string[]>();
  const roleByElementId = new Map<string, string>();
  for (const shape of deckFacts.shapes) {
    const elementId = elementIdsByShape.get(shapeKey(shape.slide_index, shape.shape_id));
    const element = elementId === undefined ? undefined : unmatched.get(elementId);
    if (elementId === undefined || element === undefined) {
      issues.push({ code: 'shape_missing', message: `Slide ${shape.slide_index}: the text ${quoted(shape.text)} is no longer in the deck.` });
      continue;
    }
    unmatched.delete(elementId);
    if (element.text !== shape.text) {
      const message = `Slide ${shape.slide_index}: the text ${quoted(shape.text)} now reads ${quoted(element.text ?? '')}.`;
      issues.push({ code: 'text_changed', message });
    }
    factIdsByElementId.set(elementId, shape.fact_ids);
    roleByElementId.set(elementId, shape.role);
  }
  for (const elementId of unmatched.keys()) {
    issues.push({ code: 'unknown_shape', message: `Element ${quoted(elementId)} is not in deck-facts.json, so nothing says which facts back it.` });
  }
  return issues.length > 0 ? { status: 'refused', issues } : { status: 'linked', factIdsByElementId, roleByElementId };
}

// The record is a file on disk, so its own citations are checked again: every fact is defined
// once, and every cited fact is defined. (A cited fact that was removed looks the same as one
// that never existed.)
function citationIssues(deckFacts: DeckFacts): LinkIssue[] {
  const issues: LinkIssue[] = [];
  const definedIds = new Set<string>();
  for (const { id } of deckFacts.facts) {
    if (definedIds.has(id)) {
      issues.push({ code: 'duplicate_fact', message: `deck-facts.json defines the fact ${quoted(id)} more than once.` });
    }
    definedIds.add(id);
  }
  for (const shape of deckFacts.shapes) {
    for (const factId of shape.fact_ids) {
      if (!definedIds.has(factId)) {
        const message = `Slide ${shape.slide_index}: the text ${quoted(shape.text)} cites the fact ${quoted(factId)}, which deck-facts.json does not define.`;
        issues.push({ code: 'undefined_fact', message });
      }
    }
  }
  return issues;
}

function shapeKey(slideIndex: unknown, shapeId: unknown): string {
  return `${String(slideIndex)}:${String(shapeId)}`;
}

// When two elements claim the same shape id, the first keeps it; the other stays unmatched.
function indexByShape(elements: ReadonlyMap<string, VisualElement>): Map<string, string> {
  const elementIdsByShape = new Map<string, string>();
  for (const [elementId, element] of elements) {
    const key = shapeKey(element.source_ref.slide, element.source_ref.shape_id);
    if (!elementIdsByShape.has(key)) {
      elementIdsByShape.set(key, elementId);
    }
  }
  return elementIdsByShape;
}
