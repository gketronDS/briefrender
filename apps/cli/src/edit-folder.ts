// One edit of plan.json in a job folder: read, apply, replace, and say what the edit left behind.
// The `edit` command and the script editor page both change a plan through this function, so the
// lock, the check of revision and fingerprint, and the notes are the same for both.
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { PlanEditIssue } from '../../orchestrator/director/plan-edit-issues.ts';
import { applyPlanEdits } from '../../orchestrator/director/plan-edits.ts';
import type { PlanEditResult } from '../../orchestrator/director/plan-edits.ts';
import { planFileText, readDeckFile, readPlanFile, replacePlanFile } from './edit-files.ts';
import type { FileIssue, FileRead } from './edit-files.ts';
import { editNotes } from './edit-notes.ts';
import { withPlanLock } from './plan-lock.ts';
import type { PlanLockIssue } from './plan-lock.ts';

type EditedPlan = Extract<PlanEditResult, { status: 'edited' }>;

export type FolderEditResult =
  | { status: 'edited'; before: VideoPlan; edited: EditedPlan; notes: string[] }
  // The ops do not fit the plan: one issue for each problem.
  | { status: 'refused'; issues: PlanEditIssue[] }
  // A file could not be read, locked or replaced.
  | { status: 'failed'; issue: FileIssue | PlanLockIssue };

export interface FolderEdit {
  folder: string;
  // Called after deck.json and plan.json were read, so their problems are reported first.
  readEdits: () => Promise<FileRead<unknown>>;
  reassemble: boolean;
  // Runs after the edit is worked out and before plan.json is replaced. Tests use it to change
  // the file at that moment.
  beforeReplace?: () => Promise<void>;
}

export async function editFolder(edit: FolderEdit): Promise<FolderEditResult> {
  // Held from the first read to the rename, so no other edit can slip in between.
  const locked = await withPlanLock(edit.folder, () => editLockedFolder(edit));
  return locked.ok ? locked.value : { status: 'failed', issue: locked.issue };
}

async function editLockedFolder({ folder, readEdits, reassemble, beforeReplace }: FolderEdit): Promise<FolderEditResult> {
  const deckRead = await readDeckFile(folder);
  if (!deckRead.ok) {
    return { status: 'failed', issue: deckRead.issue };
  }
  const planRead = await readPlanFile(folder);
  if (!planRead.ok) {
    return { status: 'failed', issue: planRead.issue };
  }
  const editsRead = await readEdits();
  if (!editsRead.ok) {
    return { status: 'failed', issue: editsRead.issue };
  }

  const before = planRead.value;
  const result = await applyPlanEdits(before, deckRead.value, editsRead.value, { reassemble });
  if (result.status === 'refused') {
    return result;
  }
  const newFile = planFileText(result.plan);
  if (!newFile.ok) {
    return { status: 'failed', issue: newFile.issue };
  }
  await beforeReplace?.();
  const issue = await replacePlanFile(folder, planRead.text, newFile.text);
  if (issue !== null) {
    return { status: 'failed', issue };
  }
  const notes = await editNotes(folder, before, result, { reassemble });
  return { status: 'edited', before, edited: result, notes };
}
