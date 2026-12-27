// Why a `project` command, or a server that works on a job folder, could not do what was asked:
// a code for programs and one plain sentence for people. It widens the refusals of
// packages/server with the ones that only a folder has.
import type { ProjectRefusal, ProjectRefusalCode } from '../../../packages/server/src/projects/refusals.ts';
import type { FileIssueCode } from './edit-files.ts';

export type FolderRefusalCode = ProjectRefusalCode | FileIssueCode | 'link_damaged';

export interface FolderRefusal extends Pick<ProjectRefusal, 'newest' | 'changedPaths'> {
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
