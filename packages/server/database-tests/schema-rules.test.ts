// The rules of the saved-project tables that guard against a mistake in our own code.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { LOCAL_PRINCIPAL, objectKey } from '../src/ports.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const WORKSPACE = LOCAL_PRINCIPAL.workspaceId;
const DECK_HASH = 'a'.repeat(64);
const INSERT_VERSION = `INSERT INTO project_versions VALUES ($1, $2, $3, $4, 'saved', '${DECK_HASH}', NULL, NULL, NULL, NULL, '{}', 'local', now())`;
const INSERT_PLAN = `INSERT INTO project_versions VALUES ($1, $2, 2, $3, 'saved', '${DECK_HASH}', '${DECK_HASH}', $4, $5, NULL, '{}', 'local', now())`;
const INSERT_RECEIPT = "INSERT INTO mutation_receipts VALUES ($1, $2, 'same-id', 'create', $3, $4, '{}', now())";

let testDatabase: TestDatabase;
let projectId: string;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
});
after(() => testDatabase.drop());

beforeEach(async () => {
  projectId = randomUUID();
  await testDatabase.database.write(async (sql) => {
    await sql.query("INSERT INTO projects VALUES ($1, $2, 'Review', 1, now(), now())", [WORKSPACE, projectId]);
    await sql.query("INSERT INTO decks VALUES ($1, $2, $3, 'deck-1', '{}', now())", [WORKSPACE, projectId, DECK_HASH]);
    await sql.query(INSERT_VERSION, [WORKSPACE, projectId, 1, randomUUID()]);
  });
});

function run(statement: string, values: unknown[]): Promise<unknown> {
  return testDatabase.database.write((sql) => sql.query(statement, values));
}

test('the newest version goes up by one', async () => {
  await testDatabase.database.write(async (sql) => {
    await sql.query(INSERT_VERSION, [WORKSPACE, projectId, 2, randomUUID()]);
    await sql.query('UPDATE projects SET head_version = 2 WHERE id = $1', [projectId]);
  });
  for (const head of [1, 4]) {
    await assert.rejects(run('UPDATE projects SET head_version = $1 WHERE id = $2', [head, projectId]), { constraint: 'head_moves_by_one' });
  }
});

test('a version out of turn is refused', async () => {
  await assert.rejects(run(INSERT_VERSION, [WORKSPACE, projectId, 9, randomUUID()]), { constraint: 'version_is_next' });
});

test('a deleted version cannot be written again', async () => {
  await testDatabase.database.write(async (sql) => {
    await sql.query(INSERT_VERSION, [WORKSPACE, projectId, 2, randomUUID()]);
    await sql.query('UPDATE projects SET head_version = 2 WHERE id = $1', [projectId]);
    await sql.query('DELETE FROM project_versions WHERE project_id = $1 AND number = 1', [projectId]);
  });
  await assert.rejects(run(INSERT_VERSION, [WORKSPACE, projectId, 1, randomUUID()]), { constraint: 'version_is_next' });
});

test('a project keeps its creation time, and can be renamed', async () => {
  await assert.rejects(run("UPDATE projects SET created_at = '2020-01-01' WHERE id = $1", [projectId]), { constraint: 'project_keeps_its_origin' });
  await run("UPDATE projects SET name = 'New name', updated_at = now() WHERE id = $1", [projectId]);
});

test('two people may use the same request id, one person may not use it twice', async () => {
  await run(INSERT_RECEIPT, [WORKSPACE, 'ann', 'hash', projectId]);
  await run(INSERT_RECEIPT, [WORKSPACE, 'bob', 'hash', projectId]);
  await assert.rejects(run(INSERT_RECEIPT, [WORKSPACE, 'ann', 'hash', projectId]), { constraint: 'mutation_receipts_pkey' });
});

test('empty or impossible values are refused', async () => {
  await assert.rejects(run(INSERT_RECEIPT, [WORKSPACE, 'cat', '', projectId]), { constraint: 'mutation_receipts_request_sha256_check' });
  await assert.rejects(run(INSERT_PLAN, [WORKSPACE, projectId, randomUUID(), 0, 'null']), { constraint: 'project_versions_plan_body_check' });
  await assert.rejects(run(INSERT_PLAN, [WORKSPACE, projectId, randomUUID(), -1, '{}']), { constraint: 'project_versions_plan_revision_check' });
  await run(INSERT_PLAN, [WORKSPACE, projectId, randomUUID(), 0, '{"name": "\\u0000"}']);
});

test('a deck file outside the assets folder is refused', async () => {
  const insertFile = 'INSERT INTO deck_files VALUES ($1, $2, $3, $4, $5)';
  const outside = ['', '/etc/passwd', '/assets/x.png', 'C:\\x.png', 'plan.json', 'deck.json', 'project.json', 'assets', 'assets/'];
  const climbing = ['../plan.json', 'assets/../plan.json', 'assets/..', 'assets\\..\\plan.json', 'assets/a\\..\\b', 'assets/..\\b'];
  for (const path of [...outside, ...climbing]) {
    await assert.rejects(run(insertFile, [WORKSPACE, projectId, DECK_HASH, path, DECK_HASH]), { constraint: 'deck_files_path_check' }, path);
  }
  const objectValues = [WORKSPACE, DECK_HASH, objectKey(WORKSPACE, DECK_HASH)];
  await run("INSERT INTO objects VALUES ($1, $2, 3, 'image/png', $3, now())", objectValues);
  await run(insertFile, [WORKSPACE, projectId, DECK_HASH, 'assets/a..b.png', DECK_HASH]);
});
