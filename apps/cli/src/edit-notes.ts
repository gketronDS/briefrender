// After an accepted edit: what still describes the plan as it was before. Each thing gets one
// line. Nothing is deleted or changed here; the user decides when to make it again.
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { PlanEditResult, SceneChange } from '../../orchestrator/director/plan-edits.ts';
import { quoted } from '../../orchestrator/director/printable-text.ts';

type EditedPlan = Extract<PlanEditResult, { status: 'edited' }>;

export async function editNotes(_folder: string, before: VideoPlan, edited: EditedPlan, options: { reassemble: boolean }): Promise<string[]> {
  const timingNote = options.reassemble ? skippedNote : oldTimingNote;
  return [
    ...factCheckNotes(before, edited.plan),
    ...edited.sceneChanges.flatMap(timingNote),
  ];
}

function factCheckNotes(before: VideoPlan, after: VideoPlan): string[] {
  const wasCleared = before.fact_check !== null && after.fact_check === null;
  return wasCleared ? ['The fact check was cleared, because it describes the earlier plan; run check again.'] : [];
}

// Without --reassemble. The planner takes a scene's duration from its words, and its camera
// moves from its duration and elements, so new elements leave only the moves behind.
function oldTimingNote(change: SceneChange): string[] {
  const oldFields: string[] = [];
  if (change.textChanged && !change.setsDuration) {
    oldFields.push('duration');
  }
  if ((change.textChanged || change.elementsChanged) && !change.setsCameraMoves) {
    oldFields.push('camera moves');
  }
  if (oldFields.length === 0) {
    return [];
  }
  const fields = oldFields.join(' and ');
  return [`Scene ${quoted(change.sceneId)}: ${fields} still fit the earlier plan, because --reassemble was not used; set them in another edit.`];
}

// With --reassemble, which never overwrites what an op sets.
function skippedNote(change: SceneChange): string[] {
  const wouldReassemble = change.textChanged || change.elementsChanged;
  if (!wouldReassemble || (!change.setsDuration && !change.setsCameraMoves)) {
    return [];
  }
  const start = `Scene ${quoted(change.sceneId)} was not reassembled, because`;
  if (change.setsDuration && change.setsCameraMoves) {
    return [`${start} ops set its duration and camera moves.`];
  }
  if (change.setsDuration) {
    return [`${start} an op sets its duration; its camera moves are as they were.`];
  }
  return [`${start} an op sets its camera moves; its duration is as it was.`];
}
