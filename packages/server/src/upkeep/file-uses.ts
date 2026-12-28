// Which projects use a stored file.
import type { SqlRunner } from '../db/database.ts';

// Every table whose rows name a stored file, in the columns workspace_id, project_id and
// object_sha256. A database test compares this list with the database itself, so that a table
// added later cannot be forgotten here.
export const TABLES_THAT_USE_FILES = ['deck_files', 'project_originals', 'voice_files', 'paid_clips'] as const;

// Null when the file has no row in `objects`: then nobody expects it to exist. An empty list means
// that it is stored, but that no project uses it.
export async function findProjectsUsingFile(sql: SqlRunner, workspaceId: string, sha256: string): Promise<string[] | null> {
  const known = await sql.query('SELECT 1 FROM objects WHERE workspace_id = $1 AND sha256 = $2', [workspaceId, sha256]);
  if (known.length === 0) {
    return null;
  }
  // The names come from the list above and never from outside, so they may stand in the statement.
  const usesInEachTable = TABLES_THAT_USE_FILES.map((table) => (
    `SELECT project_id FROM ${table} WHERE workspace_id = $1 AND object_sha256 = $2`));
  const rows = await sql.query<{ projectId: string }>(
    `SELECT project_id AS "projectId" FROM (${usesInEachTable.join(' UNION ')}) AS uses ORDER BY project_id`,
    [workspaceId, sha256],
  );
  return rows.map((row) => row.projectId);
}
