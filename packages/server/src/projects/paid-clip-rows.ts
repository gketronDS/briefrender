// The rows of the paid clips. Each function takes an open transaction or view of the database.
import type { SqlRunner } from '../db/database.ts';
import type { Principal } from '../ports.ts';
import type { LocalFile } from './deck-files.ts';
import { insertObjects } from './insert-version.ts';
import type { FileRow } from './open-project.ts';

export type PaidClipRow = FileRow & { number: number };

// The newest file that was kept under each path.
export function readNewestPaidClips(sql: SqlRunner, principal: Principal, projectId: string): Promise<PaidClipRow[]> {
  return sql.query<PaidClipRow>(
    `SELECT clip.path, clip.number, object.object_key AS key, object.sha256, object.size_bytes, object.media_type
     FROM (
       SELECT DISTINCT ON (path) * FROM paid_clips
       WHERE workspace_id = $1 AND project_id = $2 ORDER BY path, number DESC
     ) AS clip
     JOIN objects AS object ON object.workspace_id = clip.workspace_id AND object.sha256 = clip.object_sha256
     ORDER BY clip.path`,
    [principal.workspaceId, projectId],
  );
}

export interface KeptClip {
  path: string;
  sha256: string;
}

// Each file that was ever kept under each path, the newest too.
export function readEveryKeptClip(sql: SqlRunner, principal: Principal, projectId: string): Promise<KeptClip[]> {
  return sql.query<KeptClip>(
    `SELECT DISTINCT path, object_sha256 AS sha256 FROM paid_clips
     WHERE workspace_id = $1 AND project_id = $2 ORDER BY path, sha256`,
    [principal.workspaceId, projectId],
  );
}

// Those that are not the newest file of their path. A clip that was kept before a newer one is
// among them: it is what the folder holds now, so it becomes the newest again.
export function clipsToAdd(clips: readonly LocalFile[], newest: readonly PaidClipRow[]): LocalFile[] {
  const newestHashes = new Map(newest.map((row) => [row.path, row.sha256]));
  return clips.filter((clip) => newestHashes.get(clip.path) !== clip.sha256);
}

// Those of the clips to add that take the place of another file.
export function pathsToReplace(added: readonly LocalFile[], newest: readonly PaidClipRow[]): string[] {
  const keptPaths = new Set(newest.map((row) => row.path));
  return added.map((clip) => clip.path).filter((path) => keptPaths.has(path));
}

// Only under the project lock: it gives out the next number.
export async function insertPaidClips(
  sql: SqlRunner, principal: Principal, input: { projectId: string; clips: LocalFile[]; newest: readonly PaidClipRow[]; createdAt: Date },
): Promise<void> {
  const { projectId, clips, newest, createdAt } = input;
  const highestNumber = newest.reduce((highest, row) => Math.max(highest, row.number), 0);
  await insertObjects(sql, principal, clips, createdAt);
  await sql.query(
    `INSERT INTO paid_clips (workspace_id, project_id, path, number, object_sha256, created_at)
     SELECT $1, $2, file.path, $3, file.sha256, $4 FROM unnest($5::text[], $6::text[]) AS file (path, sha256)`,
    [principal.workspaceId, projectId, highestNumber + 1, createdAt, clips.map((clip) => clip.path), clips.map((clip) => clip.sha256)],
  );
}
