// Why a `project` command, or a server that works on a job folder, could not do what was asked:
// a code for programs and one plain sentence for people. It widens the refusals of
// packages/server with the ones that only a folder or a setting has.
import { ConnectionLostError, StatementRefusedError } from '../../../packages/server/src/db/database.ts';
import { ObjectStoreError } from '../../../packages/server/src/ports.ts';
import type { ObjectStoreErrorCode } from '../../../packages/server/src/ports.ts';
import type { ProjectRefusal, ProjectRefusalCode } from '../../../packages/server/src/projects/refusals.ts';
import type { FileIssueCode } from './edit-files.ts';
import type { PlanLockIssue } from './plan-lock.ts';

export type FolderRefusalCode =
  | ProjectRefusalCode
  | FileIssueCode
  | ObjectStoreErrorCode
  | PlanLockIssue['code']
  | 'link_damaged'
  | 'already_linked'
  | 'not_linked'
  | 'folder_not_empty'
  | 'setting_missing'
  | 'setting_invalid'
  | 'database_unavailable'
  | 'database_refused'
  | 'database_not_migrated'
  | 'database_too_new';

export interface FolderRefusal extends Pick<ProjectRefusal, 'newest' | 'changedPaths' | 'newestVoice'> {
  code: FolderRefusalCode;
  message: string;
}

export interface Refused {
  status: 'refused';
  refusal: FolderRefusal;
}

export function refused(code: FolderRefusalCode, message: string): Refused {
  return { status: 'refused', refusal: { code, message } };
}

// The refusal for a failure that the operations throw and that is no mistake in the program. Any
// other error is thrown on.
export function refusalForError(error: unknown): Refused {
  if (error instanceof ObjectStoreError) {
    return refused(error.code, error.message);
  }
  if (error instanceof ConnectionLostError) {
    return refused('database_unavailable', error.message);
  }
  if (error instanceof StatementRefusedError) {
    return refused('database_refused', `${error.message}.`);
  }
  throw error;
}

export async function returningRefusals<T>(work: () => Promise<T>): Promise<T | Refused> {
  try {
    return await work();
  } catch (error) {
    return refusalForError(error);
  }
}
