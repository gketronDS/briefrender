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
import { MAX_EVIDENCE_SPANS } from './fact-check-limits.ts';
import type { FactCheckLimitIssue } from './fact-check-limits.ts';
import { PlanError } from './plan-errors.ts';
import { isPlainObject, PYTHON_WHITESPACE } from './python-text.ts';

export interface EvidenceComparison {
  // Elements of the plan that the deck does not have, or whose content or evidence differs, and
  // elements that a scene features and the plan holds no copy of.
  differingElementIds: string[];
  // Elements whose evidence cannot be judged either way. Always empty today: the plan step
  // gives evidence only from what deck.json holds, so any other evidence differs.
  notComparedElementIds: string[];
}

// Refuses a deck whose elements would make more evidence than a plan can hold. Run it before
// compareEvidenceWithDeck, which makes all that evidence. It only counts, and copies nothing.
export function findComparisonIssue(plan: VideoPlan, deck: Deck): FactCheckLimitIssue | null {
  let pieceCount = 0;
  for (const elementId of Object.keys(plan.elements)) {
    const deckElement = Object.hasOwn(deck.elements, elementId) ? deck.elements[elementId] : undefined;
    pieceCount += deckElement === undefined ? 0 : countEvidencePieces(deckElement);
    if (pieceCount > MAX_EVIDENCE_SPANS) {
      const message =
        `The elements of deck.json that the plan features hold more than ${MAX_EVIDENCE_SPANS} sentences, table cells and chart values; ` +
        'split the deck into smaller decks.';
      return { code: 'too_much_deck_content', message };
    }
  }
  return null;
}

// About how many pieces of evidence the plan step makes from an element; never too few by
// more than the two axis labels of a chart.
function countEvidencePieces(element: VisualElement): number {
  const cellCount = (element.table ?? []).reduce((total, row) => total + row.length, 0);
  const chart = element.native_chart ?? {};
  let chartCount = listLength(chart.categories);
  for (const series of Array.isArray(chart.series) ? chart.series : []) {
    chartCount += 1 + (isPlainObject(series) ? listLength(series.values) : 0);
  }
  return countSentences(element.text ?? '') + cellCount + chartCount;
}

function listLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

// A sentence ends at '.', '!' or '?' with white space after it, as in splitSentences.
function countSentences(text: string): number {
  let count = text === '' ? 0 : 1;
  for (let index = 1; index < text.length; index += 1) {
    const isAfterEnd = '.!?'.includes(text.charAt(index - 1));
    if (isAfterEnd && PYTHON_WHITESPACE.test(text.charAt(index))) {
      count += 1;
    }
  }
  return count;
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
    if (!hasSameEvidence(planElement.evidence, deckEvidence)) {
      comparison.differingElementIds.push(elementId);
    }
  }
  const differingElementIds = [...comparison.differingElementIds, ...featuredIdsWithoutCopy(plan)];
  return { ...comparison, differingElementIds };
}

// The plan step copies every element that a scene features. The questions about a table come
// from that copy, so without it the check would ask nothing about the table and could pass.
function featuredIdsWithoutCopy(plan: VideoPlan): string[] {
  const featuredIds = new Set(plan.scenes.flatMap((scene) => scene.element_ids));
  return [...featuredIds].filter((elementId) => !Object.hasOwn(plan.elements, elementId));
}

// The fields evidence is made from. The plan step copies them unchanged.
function hasSameContent(planElement: VisualElement, deckElement: VisualElement): boolean {
  const contentOf = ({ id, kind, content_hash, text, table, native_chart }: VisualElement) => ({
    id, kind, content_hash, text, table, native_chart,
  });
  return isSameJson(contentOf(planElement), contentOf(deckElement));
}

// Piece by piece, stopping at the first difference. Every piece from the deck can repeat one
// long id or label, so writing them all out at once could need more memory than there is.
function hasSameEvidence(planEvidence: EvidenceSpan[], deckEvidence: EvidenceSpan[]): boolean {
  if (planEvidence.length !== deckEvidence.length) {
    return false;
  }
  return planEvidence.every((planSpan, index) => {
    const deckSpan = deckEvidence[index] as EvidenceSpan;
    const hasSameWords = planSpan.id === deckSpan.id && planSpan.kind === deckSpan.kind && planSpan.text === deckSpan.text;
    return hasSameWords && isSameJson(planSpan.locator, deckSpan.locator);
  });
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

// The evidence the plan step takes from this element: none from a picture, and none from a
// chart it cannot read, because it refuses to plan such a deck.
async function evidenceFromDeck(deck: Deck, element: VisualElement): Promise<EvidenceSpan[]> {
  try {
    const annotated = await annotateDeck({ ...deck, elements: { [element.id]: element } }, NO_MODEL, UNUSED_SETTINGS);
    return annotated.elements[element.id]?.evidence ?? [];
  } catch (error) {
    if (error instanceof PlanError) {
      return [];
    }
    throw error;
  }
}
