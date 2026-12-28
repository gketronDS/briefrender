// Saves a changed deck or plan as the next version of its project.
import { readBeforeSaving } from '../db/read-before-saving.ts';
import { mutationIdFor, requestSha256 } from '../db/run-mutation.ts';
import type { MutationOutcome, RequestIdentity } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import { commitNextVersion } from './commit-next-version.ts';
import { readExpectedVersion } from './expected-version.ts';
import type { PreparedVersion } from './prepare-version.ts';
import type { ProjectServices } from './project-services.ts';
import { NextVersionRefSchema, normalizedId } from './version-ref.ts';
import type { NextVersionRef } from './version-ref.ts';

const OPERATION = 'saveVersion';

export interface VersionToSave {
  projectId: string;
  // The id of the version this one was made from. A number would not do: see VersionRef.
  expectedVersionId: string;
  prepared: PreparedVersion;
  mutationId?: string;
}

// Throws an ObjectStoreError when a file cannot be stored; nothing was saved then.
export async function saveVersion(services: ProjectServices, principal: Principal, input: VersionToSave): Promise<MutationOutcome<NextVersionRef>> {
  const projectId = normalizedId(input.projectId);
  const expectedVersionId = normalizedId(input.expectedVersionId);
  const { prepared, mutationId } = input;
  const requestHash = requestSha256(OPERATION, [projectId, expectedVersionId, prepared.deckSha256, prepared.planSha256]);
  const request: RequestIdentity<NextVersionRef> = {
    principal,
    mutationId: mutationId ?? mutationIdFor(OPERATION, requestHash),
    operation: OPERATION,
    requestSha256: requestHash,
    parseValue: (raw) => NextVersionRefSchema.parse(raw),
  };
  const before = await readBeforeSaving(services.database, request, (sql) => readExpectedVersion(sql, principal, projectId, expectedVersionId));
  if (before.status === 'settled') {
    return before.outcome;
  }
  return commitNextVersion(services, request, { projectId, expected: before.found, prepared, reason: 'saved', editRequest: null });
}
