// The check that keeps two people from overwriting each other: a save names the version it
// started from, and that must still be the project's newest.
import type { SqlRunner } from '../db/database.ts';
import { isUuid } from '../db/run-mutation.ts';
import type { NewestVersion } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import { staleVersion } from './refusals.ts';
import type { ProjectRefusal } from './refusals.ts';
import { readSavedVersion } from './saved-version.ts';
import type { SavedVersionResult } from './saved-version.ts';

// The version a save starts from, or why it cannot. Read before the transaction, so another save
// can still come first: checkIsNewest must run again under the project lock.
export async function readExpectedVersion(sql: SqlRunner, principal: Principal, projectId: string, expectedVersionId: string): Promise<SavedVersionResult> {
  const newest = await readSavedVersion(sql, principal, projectId, null);
  if (newest.status === 'refused') {
    return newest;
  }
  const refusal = await checkIsNewest(sql, principal, projectId, newest.found, expectedVersionId);
  return refusal === null ? newest : { status: 'refused', refusal };
}

export async function checkIsNewest(
  sql: SqlRunner, principal: Principal, projectId: string, newest: NewestVersion, expectedVersionId: string,
): Promise<ProjectRefusal | null> {
  if (newest.id === expectedVersionId) {
    return null;
  }
  const expectedNumber = await findVersionNumber(sql, principal, projectId, expectedVersionId);
  if (expectedNumber === null) {
    return { code: 'version_not_found', message: 'Not saved: this project has no version with the id your copy started from.' };
  }
  const changes = await sql.query<{ path: string }>(
    `SELECT DISTINCT unnest(changed_paths) AS path FROM project_versions
     WHERE workspace_id = $1 AND project_id = $2 AND number > $3`,
    [principal.workspaceId, projectId, expectedNumber],
  );
  const changedPaths = changes.map((change) => change.path).sort();
  return staleVersion({ number: newest.number, id: newest.id }, changedPaths, expectedNumber);
}

async function findVersionNumber(sql: SqlRunner, principal: Principal, projectId: string, versionId: string): Promise<number | null> {
  if (!isUuid(versionId)) {
    return null;
  }
  const [version] = await sql.query<{ number: number }>(
    'SELECT number FROM project_versions WHERE workspace_id = $1 AND project_id = $2 AND id = $3',
    [principal.workspaceId, projectId, versionId],
  );
  return version?.number ?? null;
}
