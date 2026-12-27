// The rows of one version. Each function takes an open transaction, so that a caller decides
// what is saved together with them.
import type { SqlRunner } from '../db/database.ts';
import type { Principal } from '../ports.ts';
import type { LocalFile } from './deck-files.ts';
import type { PreparedVersion } from './prepare-version.ts';
import { storedObject } from './project-services.ts';

// One field for each column of project_versions, except the workspace and the person.
export interface NewVersionRow {
  projectId: string;
  number: number;
  id: string;
  reason: 'created' | 'saved' | 'edited';
  deckSha256: string;
  planSha256: string | null;
  planRevision: number | null;
  planText: string | null;
  // JSON text: what was asked for, when the reason is 'edited'.
  editRequest: string | null;
  changedPaths: string[];
  createdAt: Date;
}

// Sorted by hash: two saves that share files then take them in the same order, so neither can
// hold what the other waits for. A file that is already stored keeps its row.
export async function insertObjects(sql: SqlRunner, principal: Principal, files: readonly LocalFile[], createdAt: Date): Promise<void> {
  const objects = files.map((file) => storedObject(principal, file)).sort((a, b) => (a.sha256 < b.sha256 ? -1 : 1));
  await sql.query(
    `INSERT INTO objects (workspace_id, sha256, size_bytes, media_type, object_key, created_at)
     SELECT $1, file.sha256, file.size_bytes, file.media_type, file.object_key, $6
     FROM unnest($2::text[], $3::bigint[], $4::text[], $5::text[]) AS file (sha256, size_bytes, media_type, object_key)
     ON CONFLICT DO NOTHING`,
    [
      principal.workspaceId,
      objects.map((object) => object.sha256),
      objects.map((object) => object.sizeBytes),
      objects.map((object) => object.mediaType),
      objects.map((object) => object.key),
      createdAt,
    ],
  );
}

// The deck and the list of its files. A project that returns to an earlier deck finds the rows
// already there, and they are the same: a deck is named by the hash of its text.
export async function insertDeck(sql: SqlRunner, principal: Principal, input: { projectId: string; prepared: PreparedVersion; createdAt: Date }): Promise<void> {
  const { projectId, prepared, createdAt } = input;
  const { deckSha256, deckId, deckText, sourceSha256, files } = prepared;
  await sql.query(
    `INSERT INTO decks (workspace_id, project_id, sha256, deck_id, body, created_at, source_sha256)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
    [principal.workspaceId, projectId, deckSha256, deckId, deckText, createdAt, sourceSha256],
  );
  await insertObjects(sql, principal, files, createdAt);
  await sql.query(
    `INSERT INTO deck_files (workspace_id, project_id, deck_sha256, path, object_sha256)
     SELECT $1, $2, $3, file.path, file.sha256 FROM unnest($4::text[], $5::text[]) AS file (path, sha256)
     ON CONFLICT DO NOTHING`,
    [principal.workspaceId, projectId, deckSha256, files.map((file) => file.path), files.map((file) => file.sha256)],
  );
}

export async function insertVersion(sql: SqlRunner, principal: Principal, row: NewVersionRow): Promise<void> {
  await sql.query(
    `INSERT INTO project_versions (workspace_id, project_id, number, id, reason, deck_sha256, plan_sha256, plan_revision,
       plan_body, edit_request, changed_paths, actor, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      principal.workspaceId, row.projectId, row.number, row.id, row.reason, row.deckSha256, row.planSha256, row.planRevision,
      row.planText, row.editRequest, row.changedPaths, principal.actor, row.createdAt,
    ],
  );
}
