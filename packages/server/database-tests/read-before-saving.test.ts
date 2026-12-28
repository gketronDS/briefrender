import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { ConnectionLostError } from '../src/db/database.ts';
import type { Database } from '../src/db/database.ts';
import { readBeforeSaving } from '../src/db/read-before-saving.ts';
import { runMutation } from '../src/db/run-mutation.ts';
import type { Clock } from '../src/ports.ts';
import { createNotesTable, noteRequest } from '../src/testing/note-requests.ts';
import { insertProject } from '../src/testing/saved-rows.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const clock: Clock = { now: () => new Date('2026-01-02T03:04:05Z') };
const FOUND = { status: 'found' as const, found: 7 };
const readSeven = async () => FOUND;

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

test('a new request is read for, and a refusal settles it', async () => {
  assert.deepEqual(await readBeforeSaving(database, noteRequest(projectId, 'a'), readSeven), FOUND);
  const refused = { status: 'refused' as const, refusal: { code: 'nothing_changed' as const, message: 'Nothing changed.' } };
  assert.deepEqual(await readBeforeSaving(database, noteRequest(projectId, 'a'), async () => refused), { status: 'settled', outcome: refused });
});

test('a repeat is answered without reading further', async () => {
  const request = noteRequest(projectId, 'a');
  await runMutation(database, clock, request);
  const readTooFar = async () => { throw new Error('read further'); };
  const outcome = { status: 'committed', value: { note: 'a' }, replayed: true };
  assert.deepEqual(await readBeforeSaving(database, request, readTooFar), { status: 'settled', outcome });
  const reused = await readBeforeSaving(database, { ...request, requestSha256: 'other' }, readTooFar);
  assert.ok(reused.status === 'settled' && reused.outcome.status === 'refused' && reused.outcome.refusal.code === 'mutation_reused');
});

test('a request id that cannot be kept is refused, before and during the save', async () => {
  for (const mutationId of ['', 'x'.repeat(201), 'a\0', 'a\ud800']) {
    const request = noteRequest(projectId, 'a', { mutationId });
    const settled = await readBeforeSaving(database, request, readSeven);
    assert.ok(settled.status === 'settled' && settled.outcome.status === 'refused' && settled.outcome.refusal.code === 'invalid_mutation_id', JSON.stringify(mutationId));
    assert.deepEqual(await runMutation(database, clock, request), settled.outcome);
  }
});

test('a lost connection is tried again, and one that stays lost is "unavailable"', async () => {
  let failuresLeft = 2;
  const readSnapshot: Database['readSnapshot'] = async (work) => {
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      throw new ConnectionLostError('lost', false);
    }
    return database.readSnapshot(work);
  };
  const flaky: Database = { ...database, readSnapshot };
  assert.deepEqual(await readBeforeSaving(flaky, noteRequest(projectId, 'a'), readSeven), FOUND);
  failuresLeft = Infinity;
  assert.deepEqual(await readBeforeSaving(flaky, noteRequest(projectId, 'a'), readSeven), { status: 'settled', outcome: { status: 'unavailable' } });
});
