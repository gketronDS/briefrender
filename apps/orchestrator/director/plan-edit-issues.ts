// Why an edit is refused: one typed issue per problem, each with one plain sentence, in the
// style of packages/render/src/render-issues.ts. Text from a file goes through `quoted`.
import { quoted } from '../../../packages/contracts/src/printable-text.ts';

export const MAX_EDIT_OPS = 500;
// The most entries one evidence_refs, element_ids or focus_order may have.
export const MAX_LIST_ENTRIES = 1_000;

export type PlanEditIssueCode =
  | 'deck_mismatch'
  | 'duplicate_scene_id'
  | 'unknown_unit'
  | 'edits_invalid'
  | 'no_ops'
  | 'too_many_ops'
  | 'stale_revision'
  | 'fingerprint_missing'
  | 'other_plan'
  | 'op_invalid'
  | 'path_not_editable'
  | 'unknown_scene'
  | 'value_invalid'
  | 'unknown_element'
  | 'element_without_box'
  | 'unknown_evidence'
  | 'scene_duration_invalid'
  | 'too_long'
  | 'plan_invalid';

export interface PlanEditIssue {
  code: PlanEditIssueCode;
  // The scene the issue is about, or null for the plan or the ops as a whole.
  sceneId: string | null;
  message: string;
}

export const EDITABLE_PATHS =
  '/outline, /voice_id, and /scenes/<id>/ followed by narration/text, narration/evidence_refs, element_ids, duration or focus_order';

export function deckMismatch(planDeckId: string, deckId: string): PlanEditIssue {
  const message = `plan.json was made from deck ${quoted(planDeckId)}, but deck.json is deck ${quoted(deckId)}; run the plan step again on this folder.`;
  return { code: 'deck_mismatch', sceneId: null, message };
}

export function duplicateSceneId(sceneId: string): PlanEditIssue {
  const message = `Scene ${quoted(sceneId)} appears more than once in plan.json, so an edit cannot name it; run the plan step again.`;
  return { code: 'duplicate_scene_id', sceneId, message };
}

export function unknownUnit(sceneId: string, unitId: string): PlanEditIssue {
  const message = `Scene ${quoted(sceneId)} shows ${quoted(unitId)}, which is not in deck.json; run the plan step again on this folder.`;
  return { code: 'unknown_unit', sceneId, message };
}

export function editsInvalid(): PlanEditIssue {
  const message = 'The ops must be an object with "base_revision" (a whole number), "base_fingerprint" (text) and "ops" (a list).';
  return { code: 'edits_invalid', sceneId: null, message };
}

export function noOps(): PlanEditIssue {
  return { code: 'no_ops', sceneId: null, message: 'The list of ops is empty, so there is nothing to change.' };
}

export function tooManyOps(opCount: number): PlanEditIssue {
  const message = `There are ${opCount} ops; at most ${MAX_EDIT_OPS} can be applied at once.`;
  return { code: 'too_many_ops', sceneId: null, message };
}

export function staleRevision(baseRevision: number, currentRevision: number): PlanEditIssue {
  const message = `The ops were made for revision ${baseRevision}, but plan.json is at revision ${currentRevision}; read the plan again and redo the edit.`;
  return { code: 'stale_revision', sceneId: null, message };
}

// The current fingerprint is not part of the message: pasting it in would skip the question
// whether the ops fit this plan.
export function fingerprintMissing(): PlanEditIssue {
  const message =
    'The ops have no "base_fingerprint", so they may have been made for another plan; ' +
    'run inspect, check that the ops fit this plan, and add the value it prints.';
  return { code: 'fingerprint_missing', sceneId: null, message };
}

export function otherPlan(revision: number): PlanEditIssue {
  const message = `The ops were made for a plan with other content, although its revision was also ${revision}; read the plan again and redo the edit.`;
  return { code: 'other_plan', sceneId: null, message };
}

// `opNumber` counts from 1, as a person counts the entries of the list.
export function opInvalid(opNumber: number, problem: string): PlanEditIssue {
  return { code: 'op_invalid', sceneId: null, message: `Op ${opNumber} ${problem}.` };
}

export function pathNotEditable(opNumber: number, path: string): PlanEditIssue {
  const message = `Op ${opNumber}: ${quoted(path)} cannot be edited; the editable paths are ${EDITABLE_PATHS}.`;
  return { code: 'path_not_editable', sceneId: null, message };
}

export function unknownScene(opNumber: number, sceneId: string): PlanEditIssue {
  return { code: 'unknown_scene', sceneId, message: `Op ${opNumber}: the plan has no scene ${quoted(sceneId)}.` };
}

export function valueInvalid(opNumber: number, path: string, sceneId: string | null, expected: string): PlanEditIssue {
  return { code: 'value_invalid', sceneId, message: `Op ${opNumber}: the value for ${quoted(path)} must be ${expected}.` };
}

export function repeatedElement(sceneId: string, elementId: string): PlanEditIssue {
  const message = `Scene ${quoted(sceneId)}: element_ids lists ${quoted(elementId)} more than once; list each element once.`;
  return { code: 'value_invalid', sceneId, message };
}

export function elementNotOnUnit(sceneId: string, elementId: string, unitId: string): PlanEditIssue {
  const message = `Scene ${quoted(sceneId)}: ${quoted(elementId)} is not an element of ${quoted(unitId)}, the slide this scene shows.`;
  return { code: 'unknown_element', sceneId, message };
}

export function elementNotInDeck(sceneId: string, elementId: string): PlanEditIssue {
  const message = `Scene ${quoted(sceneId)}: ${quoted(elementId)} is not an element in deck.json.`;
  return { code: 'unknown_element', sceneId, message };
}

export function elementWithoutBox(sceneId: string, elementId: string): PlanEditIssue {
  const message = `Scene ${quoted(sceneId)}: ${quoted(elementId)} has no box on the slide, so a camera move to it needs a bbox of its own.`;
  return { code: 'element_without_box', sceneId, message };
}

export function unknownEvidence(sceneId: string, firstUnknownId: string, unknownCount: number): PlanEditIssue {
  const others = unknownCount > 1 ? ` (and ${unknownCount - 1} more)` : '';
  const message =
    `Scene ${quoted(sceneId)} cites evidence ${quoted(firstUnknownId)}${others}, which none of its featured elements has; ` +
    'replace its narration/evidence_refs or its element_ids.';
  return { code: 'unknown_evidence', sceneId, message };
}

export function tooManyRefs(sceneId: string): PlanEditIssue {
  const message = `Scene ${quoted(sceneId)} cites more than ${MAX_LIST_ENTRIES} evidence ids; replace its narration/evidence_refs.`;
  return { code: 'value_invalid', sceneId, message };
}

export function sceneDurationInvalid(sceneId: string, duration: number): PlanEditIssue {
  const message = `Scene ${quoted(sceneId)} would last ${duration} seconds; a duration must be more than 0.`;
  return { code: 'scene_duration_invalid', sceneId, message };
}

export function tooLong(maxSeconds: number): PlanEditIssue {
  const message = `The video would be longer than ${maxSeconds} seconds, the most that can be rendered; use shorter durations.`;
  return { code: 'too_long', sceneId: null, message };
}

export function planInvalid(): PlanEditIssue {
  return { code: 'plan_invalid', sceneId: null, message: 'The edited plan would not be a valid video plan, so nothing was changed.' };
}
