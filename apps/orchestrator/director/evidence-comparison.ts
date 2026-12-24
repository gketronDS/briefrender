// Is the evidence in the plan the evidence of the deck? A plan carries a copy of the elements
// it features, and the fact check reads only that copy. If the copy was edited, or the deck
// changed after the plan was made, a check against it says nothing about the deck.
//
// deck.json holds no evidence itself: the plan step works it out from each element's text,
// table or chart (annotateDeck). The same step is run again here, without a model, and what
// it gives must be what the plan holds.
import { isDeepStrictEqual } from 'node:util';
import type { Deck, EvidenceSpan, VisualElement } from '../../../packages/contracts/src/deck.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { ZERO_USAGE } from '../gateway/model-gateway.ts';
import type { ModelGateway } from '../gateway/model-gateway.ts';
import { annotateDeck } from './annotate.ts';
import { PlanError } from './plan-errors.ts';

export interface EvidenceComparison {
  // Elements of the plan that the deck does not have, or whose content or evidence differs.
  differingElementIds: string[];
  // Elements that carry evidence for which the deck has nothing to compare it with, such as
  // a picture, or a chart whose values are not in the deck.
  notComparedElementIds: string[];
}

export async function compareEvidenceWithDeck(plan: VideoPlan, deck: Deck): Promise<EvidenceComparison> {
  const comparison: EvidenceComparison = { differingElementIds: [], notComparedElementIds: [] };
  for (const [elementId, planElement] of Object.entries(plan.elements)) {
    const deckElement = Object.hasOwn(deck.elements, elementId) ? deck.elements[elementId] : undefined;
    if (deckElement === undefined || !hasSameContent(planElement, deckElement)) {
      comparison.differingElementIds.push(elementId);
      continue;
    }
    const deckEvidence = await evidenceFromDeck(deck, deckElement);
    if (deckEvidence === null) {
      if (planElement.evidence.length > 0) {
        comparison.notComparedElementIds.push(elementId);
      }
    } else if (!hasSameEvidence(planElement.evidence, deckEvidence)) {
      comparison.differingElementIds.push(elementId);
    }
  }
  return comparison;
}

// The fields evidence is made from. The plan step copies them unchanged.
function hasSameContent(planElement: VisualElement, deckElement: VisualElement): boolean {
  const contentOf = ({ id, kind, content_hash, text, table, native_chart }: VisualElement) => ({
    id, kind, content_hash, text, table, native_chart,
  });
  return isSameJson(contentOf(planElement), contentOf(deckElement));
}

function hasSameEvidence(planEvidence: EvidenceSpan[], deckEvidence: EvidenceSpan[]): boolean {
  const fieldsOf = ({ id, kind, text, locator }: EvidenceSpan) => ({ id, kind, text, locator });
  return isSameJson(planEvidence.map(fieldsOf), deckEvidence.map(fieldsOf));
}

// Equal once written as JSON, which is how the plan got its copy: -0, for one, becomes 0.
function isSameJson(first: unknown, second: unknown): boolean {
  return isDeepStrictEqual(JSON.parse(JSON.stringify(first)), JSON.parse(JSON.stringify(second)));
}

// The plan step asks the gateway only for a summary, which is not evidence, so an empty
// answer serves. Nothing is sent anywhere.
const NO_MODEL: ModelGateway = {
  name: 'scripted',
  sendText: async () => ({ value: '', usage: ZERO_USAGE, fromCache: false }),
  sendJson: async () => {
    throw new Error('Annotating a deck never asks for JSON.');
  },
};
const UNUSED_SETTINGS = { model: 'none', maxTokens: 1 };

// The evidence the plan step takes from this element, or null when the deck holds nothing to
// take it from.
async function evidenceFromDeck(deck: Deck, element: VisualElement): Promise<EvidenceSpan[] | null> {
  const hasContent = element.text !== null || element.table !== null || element.native_chart !== null || element.evidence.length > 0;
  if (!hasContent) {
    return null;
  }
  try {
    const annotated = await annotateDeck({ ...deck, elements: { [element.id]: element } }, NO_MODEL, UNUSED_SETTINGS);
    return annotated.elements[element.id]?.evidence ?? null;
  } catch (error) {
    // The plan step refuses a chart it cannot read, so it has no evidence for it either.
    if (error instanceof PlanError) {
      return null;
    }
    throw error;
  }
}
