// The whole planning step: deck.json in, VideoPlan out. The stages run in the reference's
// order (aacc dev@6b93724: annotate_deck, then plan_deck), each a plain function that takes
// the gateway as an argument.
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { readDeckViewer } from '../../../packages/contracts/src/drawn-deck.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { ModelGateway } from '../gateway/model-gateway.ts';
import { annotateDeck } from './annotate.ts';
import { assembleVideoPlan } from './assemble.ts';
import { checkNarrationConcurrency, narrateScenes } from './narrate.ts';
import { normalizeSceneGroups, requestOutline } from './outline.ts';
import { PlanError } from './plan-errors.ts';
import type { PlanSettings } from './plan-settings.ts';
import { assertPromptSafeDeck } from './prompt-safety.ts';

// The checks that need no model. Every way of running the planner (planDeck here, and
// runDirector in director-graph.ts) calls this first, so a bad deck or setting costs nothing.
export function checkPlanInputs(deck: Deck, settings: PlanSettings): void {
  checkNarrationConcurrency(settings.narrationConcurrency);
  assertPromptSafeDeck(deck);
  if (readDeckViewer(deck).isUnreadable) {
    throw new PlanError('invalid_deck', 'The viewer in deck.json cannot be read: it needs an audience (client, public or executive) and an outcome of one line and at most 200 characters, and nothing else.');
  }
}

export async function planDeck(deck: Deck, gateway: ModelGateway, settings: PlanSettings): Promise<VideoPlan> {
  checkPlanInputs(deck, settings);

  const annotatedDeck = await annotateDeck(deck, gateway, settings.annotate, settings.factBackedElementIds);
  const outlineReply = await requestOutline(annotatedDeck, gateway, settings.outline);
  const groups = normalizeSceneGroups(annotatedDeck, outlineReply);
  const narrations = await narrateScenes(gateway, annotatedDeck, groups, outlineReply.outline, settings);

  return assembleVideoPlan({
    deck: annotatedDeck,
    groups,
    outline: outlineReply.outline,
    narrations,
    jobId: settings.jobId,
    // Voice is chosen in a later step.
    voiceId: null,
  });
}
