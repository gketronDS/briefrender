import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { SqlRunner } from '../src/db/database.ts';
import { LOCAL_PRINCIPAL, objectKey } from '../src/ports.ts';
import { insertProject } from '../src/testing/saved-rows.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const WORKSPACE = LOCAL_PRINCIPAL.workspaceId;
const OTHER_WORKSPACE = randomUUID();

let testDatabase: TestDatabase;
let projectId: string;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  projectId = await insertProject(testDatabase.database);
  await write("INSERT INTO workspaces VALUES ($1, 'Other', now())", [OTHER_WORKSPACE]);
});
after(() => testDatabase.drop());

function write(statement: string, values: unknown[]): Promise<unknown> {
  return testDatabase.database.write((sql: SqlRunner) => sql.query(statement, values));
}

async function storedHash(workspaceId: string, digit: string): Promise<string> {
  const sha256 = digit.repeat(64);
  await write("INSERT INTO objects VALUES ($1, $2, 3, 'application/octet-stream', $3, now())", [workspaceId, sha256, objectKey(workspaceId, sha256)]);
  return sha256;
}

function insertOriginal(workspaceId: string, sha256: string, fileName: string): Promise<unknown> {
  return write('INSERT INTO project_originals VALUES ($1, $2, $3, $4, now())', [workspaceId, projectId, sha256, fileName]);
}

test('an original is kept once and never changes', async () => {
  const sha256 = await storedHash(WORKSPACE, 'b');
  await insertOriginal(WORKSPACE, sha256, 'review.pptx');
  await assert.rejects(insertOriginal(WORKSPACE, sha256, 'again.pptx'), { constraint: 'project_originals_pkey' });
  await assert.rejects(write("UPDATE project_originals SET file_name = 'other.pptx'", []), { constraint: 'never_changes' });
});

test('another workspace can use neither the project nor the file', async () => {
  const sha256 = await storedHash(WORKSPACE, 'c');
  const othersHash = await storedHash(OTHER_WORKSPACE, 'd');
  await assert.rejects(insertOriginal(OTHER_WORKSPACE, othersHash, 'x.pptx'), { constraint: 'project_originals_workspace_id_project_id_fkey' });
  await assert.rejects(insertOriginal(WORKSPACE, othersHash, 'x.pptx'), { constraint: 'project_originals_workspace_id_object_sha256_fkey' });
  // The project exists in both workspaces, and the file still belongs to one.
  await insertProject(testDatabase.database, OTHER_WORKSPACE, projectId);
  await assert.rejects(insertOriginal(OTHER_WORKSPACE, sha256, 'x.pptx'), { constraint: 'project_originals_workspace_id_object_sha256_fkey' });
});

test('a deck names the file it was read from by its hash, or names none', async () => {
  const insertDeck = "INSERT INTO decks VALUES ($1, $2, $3, 'deck-1', '{}', now(), $4)";
  await write(insertDeck, [WORKSPACE, projectId, '1'.repeat(64), 'f'.repeat(64)]);
  await write(insertDeck, [WORKSPACE, projectId, '2'.repeat(64), null]);
  await assert.rejects(write(insertDeck, [WORKSPACE, projectId, '3'.repeat(64), 'review.pptx']), { constraint: 'decks_source_sha256_check' });
});

test('a file name has 1 to 255 characters', async () => {
  const sha256 = await storedHash(WORKSPACE, 'e');
  for (const fileName of ['', 'x'.repeat(256)]) {
    await assert.rejects(insertOriginal(WORKSPACE, sha256, fileName), { constraint: 'project_originals_file_name_check' });
  }
  await insertOriginal(WORKSPACE, sha256, 'é'.repeat(255));
});
