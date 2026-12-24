import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { Database, SqlRunner } from '../src/db/database.ts';
import { findReceipt, runMutation } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import type { Clock } from '../src/ports.ts';
import { countNotes, createNotesTable, noteRequest } from '../src/testing/note-requests.ts';
import { insertProject } from '../src/testing/saved-rows.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const clock: Clock = { now: () => new Date('2026-01-02T03:04:05Z') };
const COMMITTED = { status: 'committed', value: { note: 'a' }, replayed: false };

let testDatabase: TestDatabase;
let database: Database;
let projectId: string;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  database = testDatabase.database;
  await createNotesTable(database);
});
after(() => testDatabase.drop());
beforeEach(async () => {
  projectId = await insertProject(database);
});

test('the same request twice does the work once', async () => {
  const request = noteRequest(projectId, 'a');
  assert.deepEqual(await runMutation(database, clock, request), COMMITTED);
  assert.deepEqual(await runMutation(database, clock, request), { ...COMMITTED, replayed: true });
  assert.equal(await countNotes(database, projectId), 1);
  assert.deepEqual(await findReceipt(database, LOCAL_PRINCIPAL, request.mutationId), { projectId, result: { note: 'a' } });
});

test("another person's request with the same id is not a repeat", async () => {
  const colleague = { ...LOCAL_PRINCIPAL, actor: 'colleague' };
  const request = noteRequest(projectId, 'a');
  await runMutation(database, clock, request);
  assert.equal(await findReceipt(database, colleague, request.mutationId), null);
  assert.deepEqual(await runMutation(database, clock, { ...request, principal: colleague }), COMMITTED);
});

test('one id with different content is refused', async () => {
  await runMutation(database, clock, noteRequest(projectId, 'a', { mutationId: projectId }));
  const outcome = await runMutation(database, clock, noteRequest(projectId, 'b', { mutationId: projectId }));
  assert.ok(outcome.status === 'refused' && outcome.refusal.code === 'mutation_reused');
  assert.equal(await countNotes(database, projectId), 1);
});

test('a refusal writes nothing', async () => {
  const refusal = { code: 'nothing_changed' as const, message: 'Nothing changed.' };
  const request = noteRequest(projectId, 'a');
  const workThenRefuse = async (sql: SqlRunner) => {
    await request.work(sql);
    return { status: 'refused' as const, refusal };
  };
  assert.deepEqual(await runMutation(database, clock, { ...request, work: workThenRefuse }), { status: 'refused', refusal });
  assert.equal(await countNotes(database, projectId), 0);
  assert.deepEqual(await runMutation(database, clock, request), COMMITTED);
});

test('an unknown or malformed project is refused', async () => {
  for (const lockProjectId of [randomUUID(), 'not-an-id']) {
    const outcome = await runMutation(database, clock, noteRequest(projectId, 'a', { lockProjectId }));
    assert.ok(outcome.status === 'refused' && outcome.refusal.code === 'project_not_found');
  }
});
