// The deck of a case, made from its brief by the same functions as the `brief` command, with
// the default brand. Nothing is written to disk.
import { readBrief } from '../../../packages/contracts/src/brief.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { DEFAULT_BRAND } from '../../media-executor/src/brief-deck/brand.ts';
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
  const made = makeDeck({ brief: reading.brief, briefBytes, briefFileName, brand: DEFAULT_BRAND });
  return made.status === 'refused' ? refusedFor(made.issues) : { status: 'made', deck: made.deck };
}

function refusedFor(issues: { code: string; message: string }[]): CaseDeck {
  const code = issues[0]?.code ?? 'invalid_brief';
  return { status: 'refused', code, message: issues.map((issue) => issue.message).join(' ') };
}
