import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { findReceipt, mutationIdFor, requestSha256 } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { insertProject } from '../src/testing/saved-rows.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

let testDatabase: TestDatabase;
before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
});
after(() => testDatabase.drop());

test('a receipt is found by its workspace, person and request id together', async () => {
  const { database } = testDatabase;
  const projectId = await insertProject(database);
  const insertReceipt = "INSERT INTO mutation_receipts VALUES ($1, $2, 'id-1', 'saveVersion', 'hash', $3, '{\"versionNumber\": 2}', now())";
  await database.write((sql) => sql.query(insertReceipt, [LOCAL_PRINCIPAL.workspaceId, LOCAL_PRINCIPAL.actor, projectId]));

  assert.deepEqual(await findReceipt(database, LOCAL_PRINCIPAL, 'id-1'), { projectId, result: { versionNumber: 2 } });
  assert.equal(await findReceipt(database, LOCAL_PRINCIPAL, 'id-2'), null);
  assert.equal(await findReceipt(database, { ...LOCAL_PRINCIPAL, actor: 'colleague' }, 'id-1'), null);
});

test('the same content gives the same request id, and other content another', () => {
  const idOf = (operation: string, parts: (string | number | null)[]) => mutationIdFor(operation, requestSha256(operation, parts));
  assert.equal(idOf('saveVersion', ['ab', 'c', null]), idOf('saveVersion', ['ab', 'c', null]));
  const different = [idOf('saveVersion', ['ab', 'c']), idOf('saveVersion', ['a', 'bc']), idOf('saveVersion', ['ab', 'c', null]), idOf('createProject', ['ab', 'c'])];
  assert.equal(new Set(different).size, different.length);
});
