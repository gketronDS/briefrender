// Saves a changed deck or plan as the next version of its project.
import { readBeforeSaving } from '../db/read-before-saving.ts';
import { mutationIdFor, requestSha256, settleReceipt } from '../db/run-mutation.ts';
import type { MutationOutcome, RequestIdentity } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import { commitNextVersion } from './commit-next-version.ts';
import { readExpectedVersion } from './expected-version.ts';
import type { PreparedVersion } from './prepare-version.ts';
import type { ProjectServices } from './project-services.ts';
import type { ProjectRefusal } from './refusals.ts';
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

// How the request is remembered. A caller that notes `mutationId` before it saves can ask
// settleSave later what became of the save.
export function saveRequest(principal: Principal, input: VersionToSave): RequestIdentity<NextVersionRef> {
  const projectId = normalizedId(input.projectId);
  const expectedVersionId = normalizedId(input.expectedVersionId);
  const { prepared, mutationId } = input;
  const requestHash = requestSha256(OPERATION, [projectId, expectedVersionId, prepared.deckSha256, prepared.planSha256]);
  return {
    principal,
    mutationId: mutationId ?? mutationIdFor(OPERATION, requestHash),
    operation: OPERATION,
    requestSha256: requestHash,
    parseValue: (raw) => NextVersionRefSchema.parse(raw),
  };
}

// Throws an ObjectStoreError when a file cannot be stored; nothing was saved then.
export async function saveVersion(services: ProjectServices, principal: Principal, input: VersionToSave): Promise<MutationOutcome<NextVersionRef>> {
  const projectId = normalizedId(input.projectId);
  const expectedVersionId = normalizedId(input.expectedVersionId);
  const { prepared } = input;
  const request = saveRequest(principal, input);
  const before = await readBeforeSaving(services.database, request, (sql) => readExpectedVersion(sql, principal, projectId, expectedVersionId));
  if (before.status === 'settled') {
    return before.outcome;
  }
  return commitNextVersion(services, request, { projectId, expected: before.found, prepared, reason: 'saved', editRequest: null });
}

export type SettledSave =
  | { status: 'saved'; version: NextVersionRef }
  | { status: 'not_saved' }
  | { status: 'refused'; refusal: ProjectRefusal }
  | { status: 'unavailable' };

// What became of a save whose answer never arrived. A refusal or 'unavailable' settles nothing.
export async function settleSave(services: ProjectServices, principal: Principal, noted: { projectId: string; mutationId: string }): Promise<SettledSave> {
  const receipt = await settleReceipt(services.database, principal, { ...noted, operation: OPERATION });
  switch (receipt.status) {
    case 'found':
      return { status: 'saved', version: NextVersionRefSchema.parse(receipt.result) };
    case 'not_found':
      return { status: 'not_saved' };
    default:
      return receipt;
  }
}
