// Edits a VideoPlan with no model: all the ops are applied, or none. The edit rules are the
// Python reference's (aacc dev@6b93724, `update_plan`; the ops themselves are read in
// plan-edit-ops.ts). After an edit `revision` is one higher. A scene's measured
// narration audio stays as it was, as in the reference.
//
// Difference from the reference: an edit that changes anything the fact check reads clears
// `fact_check`, so it never describes words it did not check. The reference keeps it.
//
// Difference: `total_duration` is always the sum of the scenes' durations,
// which is the length `render` produces. The reference leaves the old total.
// Difference: a camera move that names an element but has no box gets that element's box,
// because `render` reads only the box. The reference stores such a move, which does nothing.
//
// Three extensions the reference does not have:
// - an edit must carry the fingerprint of the plan it was made for (plan-fingerprint.ts);
// - an op may replace a scene's `element_ids`;
// - `reassemble` recomputes durations and camera moves with the planner's own functions.
//
// Pure: it reads and writes no file and changes none of its inputs. It is async only because
// the planner's annotator, which supplies the evidence ids, is.
import type { Deck, SourceUnit, VisualElement } from '../../../packages/contracts/src/deck.ts';
import { VideoPlanSchema } from '../../../packages/contracts/src/video-plan.ts';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { FPS, sceneFrameCount } from '../../../packages/render/src/frame-time.ts';
import { MAX_TOTAL_FRAMES } from '../../../packages/render/src/render-issues.ts';
import { buildFocusOrder, paddedBbox, sceneDurations } from './assemble.ts';
import { elementEvidence, findDeckElement } from './deck-evidence.ts';
import { collectRefs } from './narrate.ts';
import * as issues from './plan-edit-issues.ts';
import type { PlanEditIssue } from './plan-edit-issues.ts';
import { readEditsEnvelope, readOps } from './plan-edit-ops.ts';
import type { EditsEnvelope, PlanEdits, SceneEdits } from './plan-edit-ops.ts';
import { planFingerprint } from './plan-fingerprint.ts';
import { pythonSplitWhitespace, pythonSum } from './python-text.ts';

export interface PlanEditOptions {
  reassemble: boolean;
}

// What the ops did to one scene. "Changed" means the value is really different now; "sets"
// means an op named the field, whatever its value.
export interface SceneChange {
  sceneId: string;
  textChanged: boolean;
  evidenceRefsChanged: boolean;
  elementsChanged: boolean;
  setsDuration: boolean;
  setsCameraMoves: boolean;
}

export type PlanEditResult =
  | { status: 'edited'; plan: VideoPlan; changedPaths: string[]; sceneChanges: SceneChange[]; reassembledSceneIds: string[] }
  | { status: 'refused'; issues: PlanEditIssue[] };

function refused(found: PlanEditIssue[]): PlanEditResult {
  return { status: 'refused', issues: found };
}

export async function applyPlanEdits(plan: VideoPlan, deck: Deck, edits: unknown, options: PlanEditOptions): Promise<PlanEditResult> {
  const planIssues = checkPlanFitsDeck(plan, deck);
  if (planIssues.length > 0) {
    return refused(planIssues);
  }

  const envelope = readEditsEnvelope(edits);
  if (!envelope.ok) {
    return refused(envelope.issues);
  }
  const otherPlanIssue = checkMadeForThisPlan(envelope.value, plan);
  if (otherPlanIssue !== null) {
    return refused([otherPlanIssue]);
  }
  const sceneIds = new Set(plan.scenes.map((scene) => scene.id));
  const readResult = readOps(envelope.value.ops, sceneIds);
  if (!readResult.ok) {
    return refused(readResult.issues);
  }
  const planEdits = readResult.value;

  const editedPlan = withEdits(plan, planEdits);
  const referenceIssues = await checkEditedReferences(editedPlan, deck, planEdits);
  if (referenceIssues.length > 0) {
    return refused(referenceIssues);
  }
  const boxedPlan = withCameraBoxes(editedPlan, deck, planEdits);
  const elements = await withNewlyFeaturedElements(editedPlan, deck, planEdits);

  const sceneChanges = findSceneChanges(plan, planEdits);
  const reassembledSceneIds = options.reassemble ? sceneIdsToReassemble(sceneChanges) : [];
  const reassembly = options.reassemble ? reassemble(boxedPlan, deck, new Set(reassembledSceneIds)) : { plan: boxedPlan, issues: [] };
  const finalIssues = [...reassembly.issues, ...checkDurations(reassembly.plan)];
  if (finalIssues.length > 0) {
    return refused(finalIssues);
  }

  const validated = VideoPlanSchema.safeParse({
    ...reassembly.plan,
    elements,
    revision: plan.revision + 1,
    fact_check: sceneChanges.some(changesCheckedWords) ? null : plan.fact_check,
    // Summed as assembleVideoPlan sums it.
    total_duration: pythonSum(reassembly.plan.scenes.map((scene) => scene.duration)),
  });
  if (!validated.success) {
    // For example a revision past the largest whole number JSON readers agree on.
    return refused([issues.planInvalid()]);
  }
  return { status: 'edited', plan: validated.data, changedPaths: planEdits.changedPaths, sceneChanges, reassembledSceneIds };
}

// ── Checks ───────────────────────────────────────────────────────────────────

function unitsById(deck: Deck): Map<string, SourceUnit> {
  return new Map(deck.units.map((unit) => [unit.id, unit]));
}

// What `render` requires of any plan: it was made from this deck, names each scene once, and
// shows only slides the deck has. Checked first, because an edit addresses scenes by id.
export function checkPlanFitsDeck(plan: VideoPlan, deck: Deck): PlanEditIssue[] {
  if (plan.deck_id !== deck.id) {
    return [issues.deckMismatch(plan.deck_id, deck.id)];
  }
  const found: PlanEditIssue[] = [];
  const units = unitsById(deck);
  const seenIds = new Set<string>();
  for (const scene of plan.scenes) {
    if (seenIds.has(scene.id)) {
      found.push(issues.duplicateSceneId(scene.id));
    }
    seenIds.add(scene.id);
    if (!units.has(scene.source_unit_id)) {
      found.push(issues.unknownUnit(scene.id, scene.source_unit_id));
    }
  }
  return found;
}

// The revision is compared first, because it can say more: how far the plan has moved on. It is
// not enough, because every new plan starts at revision 0; the fingerprint tells those apart.
//
// The reference applies a stale edit anyway when nobody changed the same paths since. That
// needs its table of past changes; a job folder has none, so every stale edit is refused.
function checkMadeForThisPlan(edits: EditsEnvelope, plan: VideoPlan): PlanEditIssue | null {
  if (edits.baseRevision !== plan.revision) {
    return issues.staleRevision(edits.baseRevision, plan.revision);
  }
  if (edits.baseFingerprint === undefined) {
    return issues.fingerprintMissing();
  }
  return edits.baseFingerprint === planFingerprint(plan) ? null : issues.otherPlan(plan.revision);
}

// Every element and evidence id the ops name must exist. Only edited scenes are looked at.
async function checkEditedReferences(editedPlan: VideoPlan, deck: Deck, planEdits: PlanEdits): Promise<PlanEditIssue[]> {
  const units = unitsById(deck);
  const found: PlanEditIssue[] = [];
  for (const scene of editedPlan.scenes) {
    const sceneEdits = planEdits.scenes.get(scene.id);
    if (sceneEdits === undefined) {
      continue;
    }
    const elementIssues = [
      ...checkFeaturedElements(scene, sceneEdits, units.get(scene.source_unit_id), deck),
      ...checkCameraTargets(scene, sceneEdits, units.get(scene.source_unit_id), deck),
    ];
    found.push(...elementIssues);
    // With a wrong element id every citation would look wrong too, so that is said once.
    const citationsMayChange = sceneEdits.evidenceRefs !== undefined || sceneEdits.elementIds !== undefined;
    if (citationsMayChange && elementIssues.length === 0) {
      found.push(...(await checkCitations(scene, deck)));
    }
  }
  return found;
}

function checkFeaturedElements(scene: Scene, sceneEdits: SceneEdits, unit: SourceUnit | undefined, deck: Deck): PlanEditIssue[] {
  const idsOnUnit = new Set(unit?.element_ids ?? []);
  const seenIds = new Set<string>();
  const found: PlanEditIssue[] = [];
  for (const elementId of sceneEdits.elementIds ?? []) {
    if (seenIds.has(elementId)) {
      found.push(issues.repeatedElement(scene.id, elementId));
    } else if (!idsOnUnit.has(elementId) || findDeckElement(deck, elementId) === undefined) {
      found.push(issues.elementNotOnUnit(scene.id, elementId, scene.source_unit_id));
    }
    seenIds.add(elementId);
  }
  return found;
}

// A camera move may name the element it targets. With no box of its own it takes the element's
// box, so the element must be on this scene's slide and have a box. A box that is given is not
// checked: the planner writes boxes past the slide's edge for elements that hang over it, and
// render keeps the camera inside the frame whatever the box.
function checkCameraTargets(scene: Scene, sceneEdits: SceneEdits, unit: SourceUnit | undefined, deck: Deck): PlanEditIssue[] {
  const idsOnUnit = new Set(unit?.element_ids ?? []);
  // Keyed by element id, so an element many moves name is reported once.
  const found = new Map<string, PlanEditIssue>();
  for (const move of sceneEdits.focusOrder ?? []) {
    const elementId = move.element_id;
    if (elementId === null) {
      continue;
    }
    const element = findDeckElement(deck, elementId);
    if (element === undefined) {
      found.set(elementId, issues.elementNotInDeck(scene.id, elementId));
    } else if (move.bbox === null && !idsOnUnit.has(elementId)) {
      found.set(elementId, issues.elementNotOnUnit(scene.id, elementId, scene.source_unit_id));
    } else if (move.bbox === null && !hasVisibleBox(element)) {
      found.set(elementId, issues.elementWithoutBox(scene.id, elementId));
    }
  }
  return [...found.values()];
}

// False for a box of no size, and for one wholly outside the slide: cutting the padded box to
// the slide then gives a negative width or height. A line (no height, or no width) is visible.
function hasVisibleBox(element: VisualElement): boolean {
  const box = paddedBbox(element.bbox);
  return box.w >= 0 && box.h >= 0 && Math.max(box.w, box.h) > 0;
}

// The planner's rule for a model's narration: a scene may cite only the evidence of its
// featured elements. `collectRefs` is the function that sorts a reply's citations.
async function checkCitations(scene: Scene, deck: Deck): Promise<PlanEditIssue[]> {
  const evidenceRefs = scene.narration.evidence_refs;
  if (evidenceRefs.length > issues.MAX_LIST_ENTRIES) {
    return [issues.tooManyRefs(scene.id)];
  }
  const knownIds = new Set<string>();
  for (const elementId of scene.element_ids) {
    const element = findDeckElement(deck, elementId);
    const spans = element === undefined ? [] : await elementEvidence(deck, element);
    spans.forEach((span) => knownIds.add(span.id));
  }
  const { unknown } = collectRefs({ sentences: [{ text: scene.narration.text, evidence_refs: evidenceRefs }] }, knownIds);
  const firstUnknownId = unknown[0];
  return firstUnknownId === undefined ? [] : [issues.unknownEvidence(scene.id, firstUnknownId, unknown.length)];
}

// `render` refuses a scene with no usable duration and a video over its length limit.
function checkDurations(plan: VideoPlan): PlanEditIssue[] {
  const found = plan.scenes.filter((scene) => scene.duration <= 0).map((scene) => issues.sceneDurationInvalid(scene.id, scene.duration));
  if (found.length > 0) {
    return found;
  }
  const totalFrames = plan.scenes.reduce((sum, scene) => sum + sceneFrameCount(scene.duration), 0);
  return totalFrames > MAX_TOTAL_FRAMES ? [issues.tooLong(MAX_TOTAL_FRAMES / FPS)] : [];
}

// ── Building the edited plan ─────────────────────────────────────────────────

function withEdits(plan: VideoPlan, planEdits: PlanEdits): VideoPlan {
  return {
    ...plan,
    outline: planEdits.outline ?? plan.outline,
    // null is a real value here (no voice), so only undefined means "not edited".
    voice_id: planEdits.voiceId === undefined ? plan.voice_id : planEdits.voiceId,
    scenes: plan.scenes.map((scene) => withSceneEdits(scene, planEdits.scenes.get(scene.id) ?? {})),
  };
}

function withSceneEdits(scene: Scene, sceneEdits: SceneEdits): Scene {
  return {
    ...scene,
    element_ids: sceneEdits.elementIds ?? scene.element_ids,
    duration: sceneEdits.duration ?? scene.duration,
    focus_order: sceneEdits.focusOrder ?? scene.focus_order,
    narration: {
      ...scene.narration,
      text: sceneEdits.narrationText ?? scene.narration.text,
      evidence_refs: sceneEdits.evidenceRefs ?? scene.narration.evidence_refs,
    },
  };
}

// Gives each edited camera move with an element but no box the element's box, padded as the
// planner pads it. checkCameraTargets has made sure that there is one.
function withCameraBoxes(plan: VideoPlan, deck: Deck, planEdits: PlanEdits): VideoPlan {
  const scenes = plan.scenes.map((scene) => {
    const editedMoves = planEdits.scenes.get(scene.id)?.focusOrder;
    if (editedMoves === undefined) {
      return scene;
    }
    const focusOrder = editedMoves.map((move) => {
      const element = move.element_id === null ? undefined : findDeckElement(deck, move.element_id);
      const needsBox = move.bbox === null && element !== undefined;
      return needsBox ? { ...move, bbox: paddedBbox(element.bbox) } : move;
    });
    return { ...scene, focus_order: focusOrder };
  });
  return { ...plan, scenes };
}

// plan.elements holds a copy of every featured element, so the plan is self-contained. A newly
// featured one is added with its evidence but no summary, because no model has described it.
// One that is no longer featured stays: its summary may have been paid for.
async function withNewlyFeaturedElements(editedPlan: VideoPlan, deck: Deck, planEdits: PlanEdits): Promise<Record<string, VisualElement>> {
  const elements = { ...editedPlan.elements };
  for (const sceneEdits of planEdits.scenes.values()) {
    for (const elementId of sceneEdits.elementIds ?? []) {
      const element = findDeckElement(deck, elementId);
      if (element !== undefined && !Object.hasOwn(elements, elementId)) {
        elements[elementId] = { ...element, evidence: await elementEvidence(deck, element) };
      }
    }
  }
  return elements;
}

// ── What changed ─────────────────────────────────────────────────────────────

// One entry per scene the ops name, in playback order.
function findSceneChanges(planBefore: VideoPlan, planEdits: PlanEdits): SceneChange[] {
  const changes: SceneChange[] = [];
  for (const scene of planBefore.scenes) {
    const edits = planEdits.scenes.get(scene.id);
    if (edits !== undefined) {
      changes.push({
        sceneId: scene.id,
        textChanged: edits.narrationText !== undefined && edits.narrationText !== scene.narration.text,
        evidenceRefsChanged: edits.evidenceRefs !== undefined && !isSameList(edits.evidenceRefs, scene.narration.evidence_refs),
        elementsChanged: edits.elementIds !== undefined && !isSameList(edits.elementIds, scene.element_ids),
        setsDuration: edits.duration !== undefined,
        setsCameraMoves: edits.focusOrder !== undefined,
      });
    }
  }
  return changes;
}

// The fact check compares the narration with the evidence it cites and the featured elements.
function changesCheckedWords(change: SceneChange): boolean {
  return change.textChanged || change.evidenceRefsChanged || change.elementsChanged;
}

function isSameList(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

// ── Reassembly ───────────────────────────────────────────────────────────────

// The scenes whose narration text or featured elements changed, except those whose ops set the
// duration or the camera moves: what the editor chose is never overwritten.
function sceneIdsToReassemble(sceneChanges: SceneChange[]): string[] {
  const toReassemble = sceneChanges.filter((change) => {
    const setsTiming = change.setsDuration || change.setsCameraMoves;
    return !setsTiming && (change.textChanged || change.elementsChanged);
  });
  return toReassemble.map((change) => change.sceneId);
}

function reassemble(plan: VideoPlan, deck: Deck, sceneIds: ReadonlySet<string>): { plan: VideoPlan; issues: PlanEditIssue[] } {
  // The planner times all the scenes together, because it shortens every scene when the video
  // would pass its length limit. Here too, but only the listed scenes take their new duration.
  const wordCounts = plan.scenes.map((scene) => pythonSplitWhitespace(scene.narration.text).length);
  const plannerDurations = sceneDurations(wordCounts);

  const found: PlanEditIssue[] = [];
  const scenes = plan.scenes.map((scene, index) => {
    if (!sceneIds.has(scene.id)) {
      return scene;
    }
    const featured: VisualElement[] = [];
    for (const elementId of scene.element_ids) {
      const element = findDeckElement(deck, elementId);
      if (element === undefined) {
        found.push(issues.elementNotInDeck(scene.id, elementId));
      } else {
        featured.push(element);
      }
    }
    const duration = plannerDurations[index] as number;
    return { ...scene, duration, focus_order: buildFocusOrder(featured, duration) };
  });
  return { plan: { ...plan, scenes }, issues: found };
}
