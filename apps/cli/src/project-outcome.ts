// What a save says to whoever asked for it: saved, not saved, or not known.
import { stat } from 'node:fs/promises';
import type { MutationOutcome } from '../../../packages/server/src/db/run-mutation.ts';
import { planLockPath, withPlanLock } from './plan-lock.ts';
import { fileSystemError } from './plan-files.ts';
import { refused } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';

export interface NotKnown {
  status: 'unknown';
  message: string;
}

// What became of an earlier save of the same folder whose answer never arrived.
export type EarlierSave =
  // There was none, or it was found out that it did not work.
  | { status: 'none' }
  // There was none either, but this one failed before it was seen whether the folder has changed.
  // The folder may be exactly this version.
  | { status: 'not_compared'; versionNumber: number }
  | { status: 'not_known' }
  | { status: 'found'; versionNumber: number }
  // Its version was known to be saved, and only the voice was not known: that was kept.
  | { status: 'voice_found'; trackNumber: number };

// A person reads "not saved" about the folder, and not about one attempt. So a failed save says
// what is known of the attempt before it too.
export type FailedSave = (Refused | NotKnown) & { earlierSave: EarlierSave };

export const EARLIER_TRY_NOT_KNOWN = 'If an earlier try ended without an answer, it is still not known whether that one was saved.';
export const UNAVAILABLE = `The database cannot be reached, so nothing was saved now. ${EARLIER_TRY_NOT_KNOWN}`;
const NOT_KNOWN = 'The database did not answer, so it is not known whether this was saved. Run the same command again; it cannot save twice.';

export function reportOutcome<Value>(outcome: MutationOutcome<Value>): { status: 'committed'; value: Value; replayed: boolean } | Refused | NotKnown {
  switch (outcome.status) {
    case 'unavailable':
      return refused('database_unavailable', UNAVAILABLE);
    case 'unknown':
      return { status: 'unknown', message: NOT_KNOWN };
    default:
      return outcome;
  }
}

// Set when the work is done but its lock file could not be removed, as in a folder that has
// become read-only meanwhile. The answer of the work counts all the same.
export interface LeftLock {
  lockProblem?: string;
}

// Runs `work` while no other command can change the plan in the folder.
export async function withJobFolder<T extends object>(folder: string, work: () => Promise<T>): Promise<(T | Refused) & LeftLock> {
  const problem = await folderProblem(folder);
  if (problem !== null) {
    return problem;
  }
  let finished: T | null = null;
  try {
    const locked = await withPlanLock(folder, async () => {
      finished = await work();
      return finished;
    });
    return locked.ok ? locked.value : { status: 'refused', refusal: locked.issue };
  } catch (error) {
    // Only removing the lock can fail once the work has finished.
    const fileError = fileSystemError(error);
    if (finished === null || fileError === null) throw error;
    const lockProblem = `${planLockPath(folder)} could not be removed (${fileError.code}); delete that file before the next command.`;
    return { ...(finished as T), lockProblem };
  }
}

export async function folderProblem(folder: string): Promise<Refused | null> {
  try {
    const isFolder = (await stat(folder)).isDirectory();
    return isFolder ? null : refused('file_unreadable', `Cannot open the job folder: ${folder} is not a folder.`);
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return refused('file_missing', `Cannot open the job folder: ${folder} (${fileError.code}).`);
  }
}
