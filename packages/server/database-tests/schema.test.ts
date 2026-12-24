import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { SqlRunner } from '../src/db/database.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const LOCAL_WORKSPACE = '00000000-0000-4000-8000-000000000001';
const DECK_HASH = 'a'.repeat(64);
const FILE_HASH = 'b'.repeat(64);

let testDatabase: TestDatabase;
before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
});
after(() => testDatabase.drop());

function write(work: (sql: SqlRunner) => Promise<unknown>): Promise<unknown> {
  return testDatabase.database.write(work);
}

async function insertProject(sql: SqlRunner, projectId: string): Promise<void> {
  await sql.query("INSERT INTO projects VALUES ($1, $2, 'Quarterly review', 1, now(), now())", [LOCAL_WORKSPACE, projectId]);
}

async function insertDeck(sql: SqlRunner, projectId: string, body = '{}'): Promise<void> {
  await sql.query("INSERT INTO decks VALUES ($1, $2, $3, 'deck-1', $4, now())", [LOCAL_WORKSPACE, projectId, DECK_HASH, body]);
}

async function insertVersion(sql: SqlRunner, projectId: string, number: number): Promise<void> {
  const statement = `INSERT INTO project_versions (workspace_id, project_id, number, id, reason, deck_sha256, changed_paths, actor, created_at)
    VALUES ($1, $2, $3, $4, 'saved', $5, '{}', 'local', now())`;
  await sql.query(statement, [LOCAL_WORKSPACE, projectId, number, randomUUID(), DECK_HASH]);
}

async function insertObject(sql: SqlRunner, workspaceId: string, key: string): Promise<void> {
  await sql.query("INSERT INTO objects VALUES ($1, $2, 3, 'image/png', $3, now())", [workspaceId, FILE_HASH, key]);
}

async function savedProject(deckBody?: string): Promise<string> {
  const projectId = randomUUID();
  await write(async (sql) => {
    await insertProject(sql, projectId);
    await insertDeck(sql, projectId, deckBody);
    await insertVersion(sql, projectId, 1);
  });
  return projectId;
}

test('a project and its first version commit together', async () => {
  const projectId = await savedProject();
  const rows = await testDatabase.database.readSnapshot((sql) => sql.query('SELECT head_version FROM projects WHERE id = $1', [projectId]));
  assert.deepEqual(rows, [{ head_version: 1 }]);
});

test('a project without its first version is refused at COMMIT', async () => {
  let reachedCommit = false;
  const attempt = write(async (sql) => {
    await insertProject(sql, randomUUID());
    reachedCommit = true;
  });
  await assert.rejects(attempt, { constraint: 'projects_head_exists' });
  assert.equal(reachedCommit, true);
});

test('two versions with one number are refused', async () => {
  const projectId = await savedProject();
  await assert.rejects(write((sql) => insertVersion(sql, projectId, 1)), { constraint: 'project_versions_pkey' });
});

test("a version cannot use another project's deck", async () => {
  await savedProject();
  const attempt = write(async (sql) => {
    const projectWithoutDeck = randomUUID();
    await insertProject(sql, projectWithoutDeck);
    await insertVersion(sql, projectWithoutDeck, 1);
  });
  await assert.rejects(attempt, { constraint: 'project_versions_workspace_id_project_id_deck_sha256_fkey' });
});

test('json text comes back exactly', async () => {
  const body = '{"b": 1,  "a": "\\u0000", "10": [1.50], "2": null}\n';
  const projectId = await savedProject(body);
  const rows = await testDatabase.database.readSnapshot((sql) => sql.query('SELECT body::text AS body FROM decks WHERE project_id = $1', [projectId]));
  assert.deepEqual(rows, [{ body }]);
});

test("a deck file cannot use another workspace's object", async () => {
  const projectId = await savedProject();
  const attempt = write(async (sql) => {
    const otherWorkspace = randomUUID();
    await sql.query("INSERT INTO workspaces VALUES ($1, 'Other', now())", [otherWorkspace]);
    await insertObject(sql, otherWorkspace, 'other-key');
    await sql.query("INSERT INTO deck_files VALUES ($1, $2, $3, 'assets/x.png', $4)", [LOCAL_WORKSPACE, projectId, DECK_HASH, FILE_HASH]);
  });
  await assert.rejects(attempt, { constraint: 'deck_files_workspace_id_object_sha256_fkey' });
});

test('an object key that is an address is refused', async () => {
  const attempt = write((sql) => insertObject(sql, LOCAL_WORKSPACE, 'https://files.example/x'));
  await assert.rejects(attempt, { constraint: 'objects_object_key_check' });
});

test('a saved version, deck, deck file, object or receipt cannot be changed', async () => {
  const projectId = await savedProject();
  await write(async (sql) => {
    await insertObject(sql, LOCAL_WORKSPACE, 'local-key');
    await sql.query("INSERT INTO deck_files VALUES ($1, $2, $3, 'assets/x.png', $4)", [LOCAL_WORKSPACE, projectId, DECK_HASH, FILE_HASH]);
    await sql.query("INSERT INTO mutation_receipts VALUES ($1, 'm-1', 'saveVersion', 'hash', $2, '{}', now())", [LOCAL_WORKSPACE, projectId]);
  });
  const changes = {
    project_versions: "UPDATE project_versions SET actor = 'someone'",
    decks: "UPDATE decks SET deck_id = 'other'",
    deck_files: "UPDATE deck_files SET path = 'assets/y.png'",
    objects: 'UPDATE objects SET size_bytes = 4',
    mutation_receipts: "UPDATE mutation_receipts SET operation = 'other'",
  };
  for (const [table, change] of Object.entries(changes)) {
    await assert.rejects(write((sql) => sql.query(change)), { message: `rows in ${table} never change once written` });
  }
});
