// A small video made from a brief, planned by the free stand-in: what an update starts from.
import type { Brief } from '../../../../packages/contracts/src/brief.ts';
import type { Deck } from '../../../../packages/contracts/src/deck.ts';
import type { VideoPlan } from '../../../../packages/contracts/src/video-plan.ts';
import { DEFAULT_BRAND } from '../../../media-executor/src/brief-deck/brand.ts';
import { makeDeck } from '../../../media-executor/src/brief-deck/make-deck.ts';
import { createFreeStandInGateway } from '../../director/free-stand-in.ts';
import { planDeck } from '../../director/plan-deck.ts';
import { defaultPlanSettings } from '../../director/plan-settings.ts';

// A new object each time, so a test can change its own.
export function sampleBrief(): Brief {
  const source = { kind: 'statement', by: 'Ana' } as const;
  return {
    schema_version: 1,
    title: 'Week of 9 March',
    subtitle: 'What changed',
    facts: [
      { id: 'f_tests', statement: 'The checkout tests pass.', value: 318, source },
      { id: 'f_latency', statement: 'Lookup went from 480 ms to 95 ms.', source },
      { id: 'f_review', statement: 'Refunds are reviewed on Tuesday.', source },
      { id: 'f_code', statement: 'A payment is retried twice.', source },
    ],
    slides: [
      { kind: 'title', heading: 'The week in review' },
      {
        kind: 'points',
        heading: 'Where it stands',
        points: [
          { text: 'All 318 checkout tests pass', fact_ids: ['f_tests'] },
          { text: 'Refunds are reviewed on Tuesday', fact_ids: ['f_review'] },
        ],
      },
      { kind: 'chart', heading: 'Lookup time', chart: { categories: ['Before', 'After'], values: [480, 95], unit: 'ms', fact_ids: ['f_latency'] } },
      { kind: 'code', heading: 'Retries', code: { text: 'retry(2)', fact_ids: ['f_code'] } },
    ],
  };
}

export function changedBrief(change: (brief: Brief) => void): Brief {
  const brief = sampleBrief();
  change(brief);
  return brief;
}

// Slide 2, point 1, which shows the fact f_tests.
export function setFirstPoint(brief: Brief, text: string): void {
  const slide = brief.slides[1];
  if (slide?.kind !== 'points') throw new Error('slide 2 has the points');
  (slide.points[0] as { text: string }).text = text;
}

export function deckOf(brief: Brief): Deck {
  const briefBytes = new TextEncoder().encode(JSON.stringify(brief));
  const made = makeDeck({ brief, briefBytes, briefFileName: 'brief.json', brand: DEFAULT_BRAND });
  if (made.status === 'refused') {
    throw new Error(made.issues.map((issue) => issue.message).join('\n'));
  }
  return made.deck;
}

export function planOf(deck: Deck): Promise<VideoPlan> {
  return planDeck(deck, createFreeStandInGateway(), defaultPlanSettings(deck));
}
