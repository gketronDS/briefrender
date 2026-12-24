// A checked brief and a brand to the bytes of a .pptx and the record of which facts back which
// shape. Pure: it touches no files, and the same input always gives the same output.
import { createHash } from 'node:crypto';
import type { Brief } from '../../../../packages/contracts/src/brief.ts';
import type { Brand } from './brand.ts';
import type { DeckFacts, ShapeFacts } from './deck-facts.ts';
import type { DeckIssue } from './deck-issues.ts';
import { layOutBrief } from './layout.ts';
import type { SlideShape } from './layout.ts';
import { pptxParts, shapeIdOf } from './pptx-parts.ts';
import { writeZip } from './zip-writer.ts';

export interface WriteDeckInput {
  brief: Brief;
  // The brief file as it was read; the record keeps its hash.
  briefBytes: Uint8Array;
  brand: Brand;
}

export interface WrittenDeck {
  status: 'written';
  pptx: Uint8Array;
  facts: DeckFacts;
  // Where everything is, for the tests that check the pictures.
  slides: SlideShape[][];
}

export function writeDeck(input: WriteDeckInput): WrittenDeck | { status: 'refused'; issues: DeckIssue[] } {
  const { brief, brand } = input;
  const laidOut = layOutBrief(brief, brand);
  if (laidOut.status === 'refused') {
    return laidOut;
  }
  const { slides } = laidOut;
  const pptx = writeZip(pptxParts({ title: brief.title, subtitle: brief.subtitle, slides, brand }));
  const facts: DeckFacts = {
    format: 'briefrender-deck-facts/1',
    brief_sha256: sha256Hex(input.briefBytes),
    deck_sha256: sha256Hex(pptx),
    facts: brief.facts,
    shapes: slides.flatMap((shapes, index) => shapeFacts(shapes, index + 1)),
  };
  return { status: 'written', pptx, facts, slides };
}

// Text shapes only: a rectangle has no text, so the deck reader makes no element of it.
function shapeFacts(shapes: SlideShape[], slideNumber: number): ShapeFacts[] {
  const records: ShapeFacts[] = [];
  for (const [shapeIndex, shape] of shapes.entries()) {
    if (shape.kind === 'text') {
      records.push({
        slide_index: slideNumber,
        shape_id: shapeIdOf(slideNumber, shapeIndex),
        role: shape.role,
        text: shape.text,
        fact_ids: [...new Set(shape.factIds)],
      });
    }
  }
  return records;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
