// The deck of a case, made from its brief by the same functions as the `brief` command, with
// the default brand. Nothing is written to disk.
import { readBrief } from '../../../packages/contracts/src/brief.ts';
import type { Brief } from '../../../packages/contracts/src/brief.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { DEFAULT_BRAND } from '../../media-executor/src/brief-deck/brand.ts';
import type { BriefPictures } from '../../media-executor/src/brief-deck/brief-pictures.ts';
import { makeDeck } from '../../media-executor/src/brief-deck/make-deck.ts';
import type { EvaluationCase } from './case-schema.ts';

export type CaseDeck = { status: 'made'; deck: Deck } | { status: 'refused'; code: string; message: string };

export function deckOfCase(evaluationCase: EvaluationCase): CaseDeck {
  // The deck's id comes from these bytes, so the same case always gives the same deck.
  const briefBytes = new TextEncoder().encode(JSON.stringify(evaluationCase.brief));
  const reading = readBrief(briefBytes);
  if (reading.status === 'refused') {
    return refusedFor(reading.issues);
  }
  const briefFileName = `${evaluationCase.id}.json`;
  const made = makeDeck({ brief: reading.brief, briefBytes, briefFileName, brand: DEFAULT_BRAND, pictures: standInPictures(reading.brief) });
  return made.status === 'refused' ? refusedFor(made.issues) : { status: 'made', deck: made.deck };
}

// A case is one JSON file, so a picture that its brief names is not there. An evaluation does not
// need it: the planner gets only the sentence under a picture, and no video is made. An empty file
// takes its place, with a size, because the slide is laid out.
function standInPictures(brief: Brief): BriefPictures {
  const paths = brief.slides.flatMap((slide) => (slide.kind === 'code_beside_picture' ? [slide.picture.path] : []));
  return new Map(paths.map((path) => [path, { png: new Uint8Array(), widthPx: 1600, heightPx: 900 }]));
}

function refusedFor(issues: { code: string; message: string }[]): CaseDeck {
  const code = issues[0]?.code ?? 'invalid_brief';
  return { status: 'refused', code, message: issues.map((issue) => issue.message).join(' ') };
}
