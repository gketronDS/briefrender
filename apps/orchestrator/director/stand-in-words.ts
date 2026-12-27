// Makes sure that a free stand-in plan has something to say. The planner cites only elements
// worth featuring, and short texts on their own never are. The stand-in may say only what it
// can cite, so a deck with nothing but such texts got a plan with no words, and `voice` had
// nothing to speak.
import type { Deck, VisualElement } from '../../../packages/contracts/src/deck.ts';
import { annotateDeck } from './annotate.ts';
import { findDeckElement } from './deck-evidence.ts';
import { createFreeStandInGateway } from './free-stand-in.ts';
import { eligibleElements } from './outline.ts';
import { checkPlanInputs } from './plan-deck.ts';
import type { PlanSettings } from './plan-settings.ts';

function canBeCited(element: VisualElement | undefined): element is VisualElement {
  return element !== undefined && element.evidence.some((span) => span.text.trim() !== '');
}

// The settings, with the deck's first text made worth citing when nothing else would be. They
// are returned as given when the plan already has something to say, or the deck has no text.
// Only for the free stand-in: a paid run is planned exactly as it was previewed.
export async function withSomethingToSay(deck: Deck, settings: PlanSettings): Promise<PlanSettings> {
  // The planner's own first check, so that a bad deck is refused with the same sentence as before.
  checkPlanInputs(deck, settings);
  const factBackedIds = settings.factBackedElementIds ?? [];
  const annotated = await annotateDeck(deck, createFreeStandInGateway(), settings.annotate, factBackedIds);

  const featured = annotated.units.flatMap((unit) => eligibleElements(annotated, unit));
  if (featured.some((element) => canBeCited(element))) {
    return settings;
  }
  const elementsInOrder = annotated.units.flatMap((unit) => unit.element_ids.map((elementId) => findDeckElement(annotated, elementId)));
  const firstText = elementsInOrder.find((element) => canBeCited(element));
  if (firstText === undefined) {
    return settings;
  }
  return { ...settings, factBackedElementIds: [...factBackedIds, firstText.id] };
}
