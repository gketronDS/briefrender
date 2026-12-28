// Inserts a saved project's rows directly, for tests of code below the operations.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Database, SqlRunner } from '../db/database.ts';
import { LOCAL_PRINCIPAL } from '../ports.ts';

const WORKSPACE = LOCAL_PRINCIPAL.workspaceId;
const DECK_HASH = 'a'.repeat(64);

// Two workspaces may each have a project with the same id, so a test can ask for that.
export async function insertProject(database: Database, workspaceId = WORKSPACE, projectId: string = randomUUID()): Promise<string> {
  await database.write(async (sql) => {
    await sql.query("INSERT INTO projects VALUES ($1, $2, 'Review', 1, now(), now())", [workspaceId, projectId]);
    await sql.query("INSERT INTO decks VALUES ($1, $2, $3, 'deck-1', '{}', now())", [workspaceId, projectId, DECK_HASH]);
    await insertNextVersion(sql, projectId, 1, workspaceId);
  });
  return projectId;
}

export async function insertNextVersion(sql: SqlRunner, projectId: string, number: number, workspaceId = WORKSPACE): Promise<string> {
  const versionId = randomUUID();
  const statement = "INSERT INTO project_versions VALUES ($1, $2, $3, $4, 'saved', $5, NULL, NULL, NULL, NULL, '{}', 'local', now())";
  await sql.query(statement, [workspaceId, projectId, number, versionId, DECK_HASH]);
  await sql.query('UPDATE projects SET head_version = $1 WHERE workspace_id = $2 AND id = $3', [number, workspaceId, projectId]);
  return versionId;
}

// Returns when some other connection to this test database is waiting for a lock.
export async function waitUntilBlocked(sql: SqlRunner, hasEnded: () => boolean = () => false): Promise<void> {
  const isBlocked = "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'";
  const giveUpAt = Date.now() + 5_000;
  while (!hasEnded() && (await sql.query(isBlocked)).length === 0) {
    assert.ok(Date.now() < giveUpAt, 'nothing ever waited for a lock');
    await sql.query('SELECT pg_sleep(0.02), pg_stat_clear_snapshot()');
  }
}

export function countRows(database: Database, tables: readonly string[]): Promise<Record<string, number>> {
  return database.readSnapshot(async (sql) => {
    const counts: Record<string, number> = {};
    for (const table of tables) {
      const [{ count }] = await sql.query<{ count: number }>(`SELECT count(*)::integer AS count FROM ${table}`);
      counts[table] = count;
    }
    return counts;
  });
}
