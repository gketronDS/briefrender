// Inserts a saved project's rows directly, for tests of code below the operations.
import { randomUUID } from 'node:crypto';
import type { Database, SqlRunner } from '../db/database.ts';
import { LOCAL_PRINCIPAL } from '../ports.ts';

const WORKSPACE = LOCAL_PRINCIPAL.workspaceId;
const DECK_HASH = 'a'.repeat(64);

export async function insertProject(database: Database): Promise<string> {
  const projectId = randomUUID();
  await database.write(async (sql) => {
    await sql.query("INSERT INTO projects VALUES ($1, $2, 'Review', 1, now(), now())", [WORKSPACE, projectId]);
    await sql.query("INSERT INTO decks VALUES ($1, $2, $3, 'deck-1', '{}', now())", [WORKSPACE, projectId, DECK_HASH]);
    await insertNextVersion(sql, projectId, 1);
  });
  return projectId;
}

export async function insertNextVersion(sql: SqlRunner, projectId: string, number: number): Promise<string> {
  const versionId = randomUUID();
  const statement = "INSERT INTO project_versions VALUES ($1, $2, $3, $4, 'saved', $5, NULL, NULL, NULL, NULL, '{}', 'local', now())";
  await sql.query(statement, [WORKSPACE, projectId, number, versionId, DECK_HASH]);
  await sql.query('UPDATE projects SET head_version = $1 WHERE id = $2', [number, projectId]);
  return versionId;
}
