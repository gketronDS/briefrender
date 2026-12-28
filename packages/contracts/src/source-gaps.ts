// What a PDF or a notebook could not give, recorded in deck.json as `source.gaps`: a page that is
// only a picture, a cell that was never run, an output that may be out of date. The video is
// still made from the rest, so each gap must be said and not hidden.
import { z } from 'zod';
import type { Deck } from './deck.ts';

export const SourceGapSchema = z.looseObject({
  // Where in the source, for people: 'page 3', 'cell 7'.
  place: z.string(),
  // For programs, for example 'cell_not_run'.
  code: z.string(),
  // A plain sentence, without a full stop, that names the place.
  reason: z.string(),
});

export type SourceGap = z.output<typeof SourceGapSchema>;

// `source` is a free record, so the key is checked here, when it is read.
export function sourceGaps(deck: Deck): SourceGap[] {
  return z.array(SourceGapSchema).parse(deck.source.gaps ?? []);
}

// The planner lets narration cite only elements that score high enough, and a small text never
// does. In a PDF or a notebook the texts are what the video is about, so their readers mark them.
export function citableElementIds(deck: Deck): string[] {
  return Object.values(deck.elements)
    .filter((element) => element.citable === true)
    .map((element) => element.id);
}
