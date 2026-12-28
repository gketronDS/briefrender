// Moves a plan to the updated deck: new words for the scenes whose words were at risk, new
// copies of the changed elements, and nothing else. The words go in through applyPlanEdits, so
// the rules of an edit (references, durations, the cleared fact check, the revision) hold here
// too.
//
// A scene's length and camera moves are worked out again only when the planner had made them.
// When a person had chosen them, they stay.
import { isDeepStrictEqual } from 'node:util';
import type { Deck, VisualElement } from '../../../packages/contracts/src/deck.ts';
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { buildFocusOrder, sceneDurations } from '../director/assemble.ts';
import { elementEvidence, findDeckElement } from '../director/deck-evidence.ts';
import { applyPlanEdits } from '../director/plan-edits.ts';
import type { PlanEditResult } from '../director/plan-edits.ts';
import { planFingerprint } from '../director/plan-fingerprint.ts';
import { pythonSplitWhitespace } from '../director/python-text.ts';
import type { AffectedScene } from './affected-scenes.ts';
import type { TouchedElement } from './touched-elements.ts';
import type { ElementChange, UpdateIssue } from './update-deck.ts';

type EditedPlan = Extract<PlanEditResult, { status: 'edited' }>;

export interface PlanUpdateInput {
  plan: VideoPlan;
  deckBefore: Deck;
  deckAfter: Deck;
  changes: ElementChange[];
  touched: TouchedElement[];
  affected: AffectedScene[];
  // Words a person wrote, by scene id. They win over a proposal.
  words: ReadonlyMap<string, string>;
}

export type PlanUpdate =
  | { status: 'updated'; edited: EditedPlan; keptTimingIds: string[] }
  | { status: 'needs_words'; sceneIds: string[] }
  | { status: 'refused'; issues: UpdateIssue[] };

export async function updatePlan(input: PlanUpdateInput): Promise<PlanUpdate> {
  const wordIssues = checkWords(input);
  if (wordIssues.length > 0) {
    return { status: 'refused', issues: wordIssues };
  }
  const newTexts = new Map<string, string>();
  const withoutText: string[] = [];
  for (const scene of input.affected) {
    const text = input.words.get(scene.sceneId) ?? scene.proposedText;
    if (text !== null) {
      newTexts.set(scene.sceneId, text);
    } else if (scene.wordsAtRisk) {
      withoutText.push(scene.sceneId);
    }
  }
  if (withoutText.length > 0) {
    return { status: 'needs_words', sceneIds: withoutText };
  }

  const elements = await withFreshElements(input);
  const moved: VideoPlan = { ...input.plan, deck_id: input.deckAfter.id, elements };
  const { ops, keptTimingIds } = sceneOps(input, moved, newTexts);
  if (ops.length === 0) {
    // Only slides changed. applyPlanEdits refuses an empty list, so the revision is raised here.
    const plan = { ...moved, revision: moved.revision + 1, fact_check: null };
    return { status: 'updated', edited: { status: 'edited', plan, changedPaths: [], sceneChanges: [], reassembledSceneIds: [] }, keptTimingIds };
  }
  const edits = { base_revision: moved.revision, base_fingerprint: planFingerprint(moved), ops };
  const edited = await applyPlanEdits(moved, input.deckAfter, edits, { reassemble: true });
  if (edited.status === 'refused') {
    return { status: 'refused', issues: edited.issues.map(({ message }) => ({ code: 'plan_unfit', message })) };
  }
  // The check compared the narration with evidence that is no longer there.
  const plan = { ...edited.plan, fact_check: null };
  return { status: 'updated', edited: { ...edited, plan }, keptTimingIds };
}

function checkWords({ affected, words }: PlanUpdateInput): UpdateIssue[] {
  const affectedIds = new Set(affected.map((scene) => scene.sceneId));
  return [...words].flatMap(([sceneId, text]): UpdateIssue[] => {
    if (!affectedIds.has(sceneId)) {
      return [{ code: 'not_affected', message: `The words file names scene ${quoted(sceneId)}, which this update does not touch; use the edit command for it.` }];
    }
    if (text.trim() === '') {
      return [{ code: 'words_blank', message: `The words for scene ${quoted(sceneId)} are blank.` }];
    }
    return [];
  });
}

// ── The plan's copies of the elements ────────────────────────────────────────

// Every changed element that the plan holds is copied again, with the evidence it gives now. A
// chart's one-sentence summary described the old numbers, so it is dropped; the others stay.
async function withFreshElements({ plan, deckAfter, touched, changes }: PlanUpdateInput): Promise<Record<string, VisualElement>> {
  const elements = { ...plan.elements };
  const slideChangedIds = new Set(touched.filter((element) => element.slideChanged).map((element) => element.elementId));
  const movedIds = new Set(changes.map((change) => change.after.id));
  for (const [elementId, planned] of Object.entries(plan.elements)) {
    const fresh = findDeckElement(deckAfter, elementId);
    if (fresh === undefined) {
      continue;
    }
    if (slideChangedIds.has(elementId)) {
      elements[elementId] = { ...fresh, featurability: planned.featurability, evidence: await elementEvidence(deckAfter, fresh) };
    } else {
      const { fact_ids: _factIdsBefore, ...kept } = planned;
      const facts = fresh.fact_ids === undefined ? {} : { fact_ids: fresh.fact_ids };
      elements[elementId] = { ...kept, ...facts, bbox: movedIds.has(elementId) ? fresh.bbox : planned.bbox };
    }
  }
  return elements;
}

// ── The edits, scene by scene ────────────────────────────────────────────────

interface ReplaceOp {
  op: 'replace';
  path: string;
  value: unknown;
}

function sceneOps(input: PlanUpdateInput, moved: VideoPlan, newTexts: ReadonlyMap<string, string>): { ops: ReplaceOp[]; keptTimingIds: string[] } {
  const affectedIds = new Set(input.affected.map((scene) => scene.sceneId));
  const plannerMadeIds = scenesTimedByPlanner(input.plan, input.deckBefore);
  const movedElementIds = new Set(input.changes.filter(({ before, after }) => !isDeepStrictEqual(before.bbox, after.bbox)).map((change) => change.after.id));
  const ops: ReplaceOp[] = [];
  const keptTimingIds: string[] = [];

  for (const scene of moved.scenes.filter((candidate) => affectedIds.has(candidate.id))) {
    const replace = (field: string, value: unknown) => ops.push({ op: 'replace', path: `/scenes/${scene.id}/${field}`, value });
    const text = newTexts.get(scene.id) ?? scene.narration.text;
    const textChanges = text !== scene.narration.text;
    if (textChanges) {
      replace('narration/text', text);
    }
    const refs = refsAfter(scene, moved);
    if (!isDeepStrictEqual(refs, scene.narration.evidence_refs)) {
      replace('narration/evidence_refs', refs);
    }
    const isPlannerMade = plannerMadeIds.has(scene.id);
    if (textChanges && !isPlannerMade) {
      // Named with their own values, which tells applyPlanEdits to leave both alone.
      replace('duration', scene.duration);
      replace('focus_order', scene.focus_order);
      keptTimingIds.push(scene.id);
    }
    const lookedAtMovedElement = scene.element_ids.some((id) => movedElementIds.has(id));
    if (!textChanges && isPlannerMade && lookedAtMovedElement) {
      replace('focus_order', buildFocusOrder(featuredElements(scene, input.deckAfter), scene.duration));
    }
  }
  return { ops, keptTimingIds };
}

function featuredElements(scene: Scene, deck: Deck): VisualElement[] {
  return scene.element_ids.flatMap((id) => findDeckElement(deck, id) ?? []);
}

// The scenes whose length and camera moves are exactly what the planner gives for their words.
function scenesTimedByPlanner(plan: VideoPlan, deck: Deck): Set<string> {
  const durations = sceneDurations(plan.scenes.map((scene) => pythonSplitWhitespace(scene.narration.text).length));
  const plannerMade = plan.scenes.filter((scene, index) => {
    const duration = durations[index] as number;
    return scene.duration === duration && isDeepStrictEqual(scene.focus_order, buildFocusOrder(featuredElements(scene, deck), duration));
  });
  return new Set(plannerMade.map((scene) => scene.id));
}

// The scene's citations, each still leading to something. When a changed text has fewer
// sentences than before, some of its evidence ids are gone; the scene then cites the whole text.
function refsAfter(scene: Scene, moved: VideoPlan): string[] {
  const refs = new Set<string>();
  for (const ref of scene.narration.evidence_refs) {
    const element = Object.values(moved.elements).find((candidate) => ref.startsWith(`${candidate.id}:`));
    const isStillThere = element === undefined || element.evidence.some((span) => span.id === ref);
    if (isStillThere) {
      refs.add(ref);
    } else {
      element.evidence.forEach((span) => refs.add(span.id));
    }
  }
  return [...refs];
}
