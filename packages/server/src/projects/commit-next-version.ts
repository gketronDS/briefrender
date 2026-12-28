// Adds one version after the newest one. This is the only code that adds a version to an
// existing project, and it moves the project's head_version in the same transaction.
import { runMutation } from '../db/run-mutation.ts';
import type { MutationOutcome, NewestVersion, RequestIdentity } from '../db/run-mutation.ts';
import { changedPaths } from './changed-paths.ts';
import { checkIsNewest } from './expected-version.ts';
import { insertDeck, insertVersion } from './insert-version.ts';
import type { PreparedVersion } from './prepare-version.ts';
import { uploadFiles } from './project-services.ts';
import type { ProjectServices } from './project-services.ts';
import type { SavedVersion } from './saved-version.ts';
import type { NextVersionRef } from './version-ref.ts';

export interface NextVersion {
  projectId: string;
  // What the save starts from, as readExpectedVersion found it.
  expected: SavedVersion;
  prepared: PreparedVersion;
  reason: 'saved' | 'edited';
  // JSON text: what was asked for, when the reason is 'edited'.
  editRequest: string | null;
}

export async function commitNextVersion(
  services: ProjectServices, request: RequestIdentity<NextVersionRef>, next: NextVersion,
): Promise<MutationOutcome<NextVersionRef>> {
  const { principal } = request;
  const { projectId, expected, prepared, reason, editRequest } = next;
  const { deckSha256, planSha256, planRevision, planText } = prepared;
  const hasNewDeck = deckSha256 !== expected.deckSha256;
  if (!hasNewDeck && planSha256 === expected.planSha256) {
    const message = `Nothing has changed since version ${expected.number}, so there is nothing to save.`;
    return { status: 'refused', refusal: { code: 'nothing_changed', message } };
  }
  const version: NextVersionRef = { projectId, versionNumber: expected.number + 1, versionId: services.ids.newId(), planRevision };
  const createdAt = services.clock.now();
  const paths = changedPaths(expected, prepared);
  // An unchanged deck is stored already, with its files.
  if (hasNewDeck) {
    await uploadFiles(services, principal, prepared.files);
  }
  return runMutation(services.database, services.clock, {
    ...request,
    lockProjectId: projectId,
    work: async (sql, newest) => {
      // Never null here, because the project is locked.
      const refusal = await checkIsNewest(sql, principal, projectId, newest as NewestVersion, expected.id);
      if (refusal !== null) {
        return { status: 'refused', refusal };
      }
      if (hasNewDeck) {
        await insertDeck(sql, principal, { projectId, prepared, createdAt });
      }
      await insertVersion(sql, principal, {
        projectId, number: version.versionNumber, id: version.versionId, reason, deckSha256, planSha256, planRevision, planText,
        editRequest, changedPaths: paths, createdAt,
      });
      await sql.query(
        'UPDATE projects SET head_version = $3, updated_at = $4 WHERE workspace_id = $1 AND id = $2',
        [principal.workspaceId, projectId, version.versionNumber, createdAt],
      );
      return { status: 'done', projectId, value: version };
    },
  });
}
