// Runs today's fact check over the marked narrations. Free: no model is asked.
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import type { NarrationFactCheck } from '../../../packages/contracts/src/fact-check.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { annotateDeck } from '../director/annotate.ts';
import { claimsToAudit, evidenceById } from '../director/fact-check-claims.ts';
import { checkPlan } from '../director/fact-check.ts';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import type { CheckedExample } from './checker-quality.ts';
import { NARRATION_EXAMPLES } from './narration-examples.ts';
import type { RightKind, WrongKind } from './narration-examples.ts';

export interface MeasuredNarration extends CheckedExample {
  element: string;
  kind: WrongKind | RightKind;
  narration: string;
}

export interface Setting {
  // Real narrations cite the evidence they are based on, and the fact check then skips their
  // sentences. Without a citation it looks at every sentence.
  cites: boolean;
  // The fact check gives one verdict for a whole plan. Alone, the narration is the whole plan. In a
  // deck it is one of eight scenes and the other seven read their slides out, so one error weighs
  // little. Real plans lie somewhere between.
  inDeck: boolean;
}

export async function measureFactCheck(setting: Setting): Promise<MeasuredNarration[]> {
  const deck = await deckWithAllElements();
  return NARRATION_EXAMPLES.flatMap(({ element, right, wrong }, index) => {
    const measure = (kind: WrongKind | RightKind, narration: string, isWrong: boolean): MeasuredNarration => {
      return { element, kind, narration, isWrong, answer: factCheckAnswer(deck, index, narration, setting) };
    };
    return [...right.map(([kind, narration]) => measure(kind, narration, false)), ...wrong.map(([kind, narration]) => measure(kind, narration, true))];
  });
}

const elementId = (index: number) => `element-${index}`;

// The evidence is what the plan step takes from each element.
async function deckWithAllElements(): Promise<Deck> {
  const elements = NARRATION_EXAMPLES.map(({ content }, index) => {
    const id = elementId(index);
    return [id, { id, bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: `made-up-${index}`, ...content }];
  });
  const deck = parseDeck({ id: 'deck', source: {}, units: [], elements: Object.fromEntries(elements) });
  return annotateDeck(deck, createFreeStandInGateway(), { model: 'none', maxTokens: 1 });
}

function factCheckAnswer(deck: Deck, measuredIndex: number, narration: string, setting: Setting): CheckedExample['answer'] {
  const scenes = NARRATION_EXAMPLES.flatMap(({ right }, index) => {
    if (index === measuredIndex) {
      return [sceneFor(deck, index, narration, setting.cites)];
    }
    // The first right narration of each element uses the slide's own words.
    return setting.inDeck ? [sceneFor(deck, index, right[0]?.[1] ?? '', setting.cites)] : [];
  });
  const shown = scenes.flatMap((scene) => scene.element_ids);
  const elements = Object.fromEntries(shown.map((id) => [id, deck.elements[id]]));
  const plan = parseVideoPlan({ id: 'plan', job_id: 'job', deck_id: 'deck', total_duration: 5, scenes, elements });
  const report = checkPlan(plan);
  if (!report.passed) {
    return 'flagged';
  }
  return wasCompared(plan, report, `scene-${measuredIndex}`) ? 'not_flagged' : 'not_looked';
}

function sceneFor(deck: Deck, index: number, narration: string, cites: boolean) {
  const id = elementId(index);
  const evidenceRefs = cites ? deck.elements[id]?.evidence.map((span) => span.id) : [];
  return { id: `scene-${index}`, source_unit_id: 'unit', element_ids: [id], narration: { text: narration, evidence_refs: evidenceRefs }, duration: 5 };
}

function wasCompared(plan: VideoPlan, report: NarrationFactCheck, sceneId: string): boolean {
  const evidence = evidenceById(plan);
  const hasClaims = plan.scenes.some((scene) => scene.id === sceneId && claimsToAudit(scene, evidence).claims.length > 0);
  return hasClaims || report.questions.some((question) => question.scene_id === sceneId);
}
