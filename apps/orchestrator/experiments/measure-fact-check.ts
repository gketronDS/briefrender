// Runs today's fact check over the marked narrations. Free: no model is asked.
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { annotateDeck } from '../director/annotate.ts';
import { claimsToAudit, evidenceById } from '../director/fact-check-claims.ts';
import { checkPlan } from '../director/fact-check.ts';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import type { CheckedExample } from './checker-quality.ts';
import { NARRATION_EXAMPLES } from './narration-examples.ts';
import type { ElementContent, RightKind, WrongKind } from './narration-examples.ts';

export interface MeasuredNarration extends CheckedExample {
  element: string;
  kind: WrongKind | RightKind;
  narration: string;
}

// Real narrations cite the evidence they are based on, and the fact check then skips their
// sentences. Without a citation it looks at every sentence, so we measure both ways.
export async function measureFactCheck(options: { cites: boolean }): Promise<MeasuredNarration[]> {
  const measured: MeasuredNarration[] = [];
  for (const { element, content, right, wrong } of NARRATION_EXAMPLES) {
    const deck = await deckWith(content);
    for (const [kind, narration] of right) {
      measured.push({ element, kind, narration, isWrong: false, answer: factCheckAnswer(deck, narration, options.cites) });
    }
    for (const [kind, narration] of wrong) {
      measured.push({ element, kind, narration, isWrong: true, answer: factCheckAnswer(deck, narration, options.cites) });
    }
  }
  return measured;
}

// A deck with one element, and the evidence that the plan step takes from it.
async function deckWith(content: ElementContent): Promise<Deck> {
  const element = { id: 'shown', bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: 'made-up', ...content };
  const deck = parseDeck({ id: 'deck', source: {}, units: [], elements: { shown: element } });
  return annotateDeck(deck, createFreeStandInGateway(), { model: 'none', maxTokens: 1 });
}

function factCheckAnswer(deck: Deck, narration: string, cites: boolean): CheckedExample['answer'] {
  const evidenceRefs = cites ? deck.elements['shown']?.evidence.map((span) => span.id) : [];
  const scene = {
    id: 'scene',
    source_unit_id: 'unit',
    element_ids: ['shown'],
    narration: { text: narration, evidence_refs: evidenceRefs },
    duration: 5,
  };
  const plan = parseVideoPlan({ id: 'plan', job_id: 'job', deck_id: 'deck', total_duration: 5, scenes: [scene], elements: deck.elements });
  const report = checkPlan(plan);
  if (!report.passed) {
    return 'flagged';
  }
  const comparedClaims = plan.scenes.some((planned) => claimsToAudit(planned, evidenceById(plan)).claims.length > 0);
  return comparedClaims || report.questions.length > 0 ? 'not_flagged' : 'not_looked';
}
