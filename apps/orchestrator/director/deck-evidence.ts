// The evidence the planner's annotator finds in one element, worked out with no model.
// deck.json as step 1 writes it carries no evidence: the planner adds it while it plans and
// keeps it only for featured elements (plan.elements). An edit must also check citations of
// elements that were not featured before, so the evidence is derived from the deck again.
import type { Deck, EvidenceSpan, VisualElement } from '../../../packages/contracts/src/deck.ts';
import { ZERO_USAGE } from '../gateway/model-gateway.ts';
import type { ModelGateway } from '../gateway/model-gateway.ts';
import { annotateDeck } from './annotate.ts';
import { PlanError } from './plan-errors.ts';

// The annotator asks a model for a chart's or table's one-sentence summary, never for
// evidence. This gateway sends nothing and answers with no text; the summary is discarded.
const NO_MODEL_GATEWAY: ModelGateway = {
  name: 'free-stand-in',
  async sendText() {
    return { value: '', usage: ZERO_USAGE, fromCache: false };
  },
  async sendJson() {
    throw new Error('annotation asks for no JSON reply');
  },
};
const UNUSED_MODEL_SETTINGS = { model: 'none', maxTokens: 0 };

export function findDeckElement(deck: Deck, elementId: string): VisualElement | undefined {
  // hasOwn, so an id such as 'constructor' is not read from Object.prototype.
  return Object.hasOwn(deck.elements, elementId) ? deck.elements[elementId] : undefined;
}

// Each element is annotated in a deck of its own, so one unreadable chart does not hide the
// evidence of every other element. An unreadable chart (PlanError), or one too large for the
// annotator (RangeError), has none.
export async function elementEvidence(deck: Deck, element: VisualElement): Promise<EvidenceSpan[]> {
  const deckOfOne: Deck = { ...deck, elements: { element } };
  try {
    const annotated = await annotateDeck(deckOfOne, NO_MODEL_GATEWAY, UNUSED_MODEL_SETTINGS);
    return annotated.elements.element?.evidence ?? [];
  } catch (error) {
    if (error instanceof PlanError || error instanceof RangeError) {
      return [];
    }
    throw error;
  }
}
