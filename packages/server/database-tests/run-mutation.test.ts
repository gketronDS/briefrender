import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { Database, SqlRunner } from '../src/db/database.ts';
import { openPgDatabase } from '../src/db/pg-database.ts';
import { findReceipt, runMutation } from '../src/db/run-mutation.ts';
import type { NewestVersion } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import type { Clock } from '../src/ports.ts';
import { countNotes, createNotesTable, noteRequest } from '../src/testing/note-requests.ts';
import { insertNextVersion, insertProject } from '../src/testing/saved-rows.ts';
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

for (const isLocked of [true, false]) {
  test(`the same request at the same moment does the work once, ${isLocked ? 'with' : 'without'} a project to lock`, async () => {
    const request = noteRequest(projectId, 'a', { lockProjectId: isLocked ? projectId : null });
    let arrived = 0;
    let letBothGo = (): void => {};
    const bothArrived = new Promise<void>((resolve) => { letBothGo = resolve; });
    // Without a lock, both must be past the receipt check before either writes its receipt.
    const work = async (sql: SqlRunner, newest: NewestVersion | null) => {
      arrived += 1;
      if (isLocked || arrived === 2) {
        letBothGo();
      }
      await bothArrived;
      return request.work(sql, newest);
    };
    const outcomes = await Promise.all([runMutation(database, clock, { ...request, work }), runMutation(database, clock, { ...request, work })]);
    const replays = outcomes.map((outcome) => outcome.status === 'committed' && outcome.replayed);
    assert.deepEqual(replays.sort(), [false, true]);
    assert.equal(await countNotes(database, projectId), 1);
  });
}

test('a save that waited sees the version saved meanwhile', async () => {
  let seen: NewestVersion | null = null;
  let waiting: Promise<unknown> = Promise.resolve();
  let versionId = '';
  await database.write(async (sql) => {
    versionId = await insertNextVersion(sql, projectId, 2);
    const request = noteRequest(projectId, 'a');
    waiting = runMutation(database, clock, { ...request, work: (other, newest) => { seen = newest; return request.work(other, newest); } });
    await waitUntilBlocked(sql);
  });
  await waiting;
  assert.deepEqual(seen, { number: 2, id: versionId });
});

async function waitUntilBlocked(sql: SqlRunner): Promise<void> {
  const isBlocked = "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'";
  const giveUpAt = Date.now() + 5_000;
  while ((await sql.query(isBlocked)).length === 0) {
    assert.ok(Date.now() < giveUpAt, 'the second save never waited for the lock');
    await sql.query('SELECT pg_sleep(0.02), pg_stat_clear_snapshot()');
  }
}

test('a project that stays locked is reported as busy', async () => {
  const impatient = openPgDatabase(testDatabase.url, { lockMs: 100 });
  await database.write(async (sql) => {
    await sql.query('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
    const refusal = { code: 'project_busy', message: 'Not saved: another save is still running. Try again.' };
    assert.deepEqual(await runMutation(impatient, clock, noteRequest(projectId, 'a')), { status: 'refused', refusal });
  });
  await impatient.close();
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
    await request.work(sql, null);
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
