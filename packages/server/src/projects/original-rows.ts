// The rows about a project's original upload. Opening and editing never read the file itself.
import type { SqlRunner } from '../db/database.ts';
import type { Principal } from '../ports.ts';
import { insertObjects } from './insert-version.ts';
import type { OriginalFile } from './original-file.ts';

// A file that this project already keeps stays as it is, with the name it was first given.
export async function insertOriginal(sql: SqlRunner, principal: Principal, input: { projectId: string; file: OriginalFile; createdAt: Date }): Promise<void> {
  const { projectId, file, createdAt } = input;
  await insertObjects(sql, principal, [file], createdAt);
  await sql.query(
    `INSERT INTO project_originals (workspace_id, project_id, object_sha256, file_name, created_at)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
    [principal.workspaceId, projectId, file.sha256, file.fileName, createdAt],
  );
}
