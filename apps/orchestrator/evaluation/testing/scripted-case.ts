// Turns a hand-written narration into the scripted gateway's replies for one case, with one
// scene per slide. The prompts are built by the planner's own functions, so the plan is made by
// the real planning code and only the model's words are scripted.
import { annotateDeck, chartOnelinerPrompt } from '../../director/annotate.ts';
import { createFreeStandInGateway } from '../../director/free-stand-in.ts';
import { buildNarrationPrompt, collectRefs, provisionalWordBudget, retryPrompt } from '../../director/narrate.ts';
import type { NarrationReply } from '../../director/narrate.ts';
import { buildOutlinePrompt, normalizeSceneGroups } from '../../director/outline.ts';
import type { OutlineReply } from '../../director/outline.ts';
import { defaultPlanSettings } from '../../director/plan-settings.ts';
import { createScriptedGateway } from '../../gateway/scripted-gateway.ts';
import type { ScriptedCall, ScriptedGateway } from '../../gateway/scripted-gateway.ts';
import { deckOfCase } from '../case-deck.ts';
import type { EvaluationCase } from '../case-schema.ts';

export interface ScriptedSentence {
  text: string;
  // The facts it cites, through the elements that show them.
  facts?: string[];
  // Evidence ids written as they are, to cite something that does not exist.
  refs?: string[];
}

// Sentences by slide number; a slide that is left out gets no words.
export type ScriptedNarration = Record<number, ScriptedSentence[]>;

export async function scriptedGatewayFor(evaluationCase: EvaluationCase, narration: ScriptedNarration): Promise<ScriptedGateway> {
  const caseDeck = deckOfCase(evaluationCase);
  if (caseDeck.status === 'refused') {
    throw new Error(caseDeck.message);
  }
  const settings = defaultPlanSettings(caseDeck.deck);
  const deck = await annotateDeck(caseDeck.deck, createFreeStandInGateway(), settings.annotate, settings.factBackedElementIds);
  const summary = (await createFreeStandInGateway().sendText({ stage: 'annotate', label: '', model: '', maxTokens: 1, prompt: '' })).value;
  const charts = Object.values(deck.elements).filter((element) => element.kind === 'chart');
  const calls: ScriptedCall[] = charts.map((chart) => ({ prompt: chartOnelinerPrompt(chart), reply: summary }));

  const scenes = deck.units.map((unit) => ({ unit_ids: [unit.id], featured_element_ids: [], summary: '' }));
  const outlineReply: OutlineReply = { outline: 'Scripted.', scenes, dropped_unit_ids: [] };
  calls.push({ prompt: buildOutlinePrompt(deck), reply: outlineReply });

  for (const [index, group] of normalizeSceneGroups(deck, outlineReply).entries()) {
    const featured = group.featuredElementIds.map((elementId) => deck.elements[elementId]).filter((element) => element !== undefined);
    const spanIdsOfFact = (factId: string) =>
      featured.filter((element) => element.fact_ids?.includes(factId)).flatMap((element) => element.evidence.map((span) => span.id));
    const sentences = (narration[index + 1] ?? []).map(({ text, facts = [], refs = [] }) => {
      const cited = facts.flatMap(spanIdsOfFact);
      return { text, evidence_refs: [...cited, ...refs] };
    });
    const reply: NarrationReply = { sentences };
    const prompt = buildNarrationPrompt(deck, group.unitIds, featured, outlineReply.outline, provisionalWordBudget(featured.length));
    calls.push({ prompt, reply });

    // The planner asks once more when an id is unknown; the scripted model does not improve.
    const knownIds = new Set(featured.flatMap((element) => element.evidence.map((span) => span.id)));
    const { unknown } = collectRefs(reply, knownIds);
    if (unknown.length > 0) {
      calls.push({ prompt: retryPrompt(prompt, unknown, knownIds), reply });
    }
  }
  return createScriptedGateway(calls);
}
