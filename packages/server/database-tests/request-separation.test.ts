// Two rules that everything later rests on: one workspace never reads, locks or replays what
// belongs to another, and a receipt is looked up only once the project is locked.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { Database } from '../src/db/database.ts';
import { openPgDatabase } from '../src/db/pg-database.ts';
import { findReceipt, runMutation } from '../src/db/run-mutation.ts';
import type { MutationOutcome, MutationRequest, NewestVersion } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import type { Clock, Principal } from '../src/ports.ts';
import { countNotes, createNotesTable, noteRequest } from '../src/testing/note-requests.ts';
import type { NoteValue } from '../src/testing/note-requests.ts';
import { insertNextVersion, insertProject, waitUntilBlocked } from '../src/testing/saved-rows.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const clock: Clock = { now: () => new Date('2026-01-02T03:04:05Z') };
// The same person's name in another workspace, so that only the workspace tells them apart.
const STRANGER: Principal = { ...LOCAL_PRINCIPAL, workspaceId: randomUUID() };

let testDatabase: TestDatabase;
let database: Database;
let projectId: string;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  database = testDatabase.database;
  await createNotesTable(database);
  await database.write((sql) => sql.query("INSERT INTO workspaces VALUES ($1, 'Other', now())", [STRANGER.workspaceId]));
});
after(() => testDatabase.drop());
beforeEach(async () => {
  projectId = await insertProject(database);
});

test("a project of another workspace cannot be changed, and looks unknown", async () => {
  let workRan = false;
  const request = noteRequest(projectId, 'a', { principal: STRANGER, work: async () => { workRan = true; throw new Error('work ran'); } });
  const outcome = await runMutation(database, clock, request);
  assert.ok(outcome.status === 'refused' && outcome.refusal.code === 'project_not_found');
  assert.equal(workRan, false);
});

test("a receipt of another workspace is neither found nor replayed", async () => {
  await insertProject(database, STRANGER.workspaceId, projectId);
  const request = noteRequest(projectId, 'a');
  await runMutation(database, clock, request);
  assert.equal(await findReceipt(database, STRANGER, request.mutationId), null);
  const outcome = await runMutation(database, clock, { ...request, principal: STRANGER });
  assert.deepEqual(outcome, { status: 'committed', value: { note: 'a' }, replayed: false });
  assert.equal(await countNotes(database, projectId), 2);
});

test("a save neither waits for another workspace's project nor sees its versions", async () => {
  await insertProject(database, STRANGER.workspaceId, projectId);
  const impatient = openPgDatabase(testDatabase.url, { lockMs: 300 });
  let seen: NewestVersion | null = null;
  try {
    await database.write(async (sql) => {
      await insertNextVersion(sql, projectId, 2, STRANGER.workspaceId);
      const request = noteRequest(projectId, 'a');
      const outcome = await runMutation(impatient, clock, { ...request, work: (other, newest) => { seen = newest; return request.work(other, newest); } });
      assert.equal(outcome.status, 'committed');
    });
    await runMutation(database, clock, noteRequest(projectId, 'b', { work: async (sql, newest) => { seen = newest; return noteRequest(projectId, 'b').work(sql, newest); } }));
    assert.equal((seen as NewestVersion | null)?.number, 1);
  } finally {
    await impatient.close();
  }
});

test('a repeat that waited for the first save is told "already saved", not "stale"', async () => {
  let expectedVersionId: string | null = null;
  let repeat: Promise<MutationOutcome<NoteValue>> | null = null;
  // Like a real save: it is stale unless it starts from the newest version, and adds the next.
  const work: MutationRequest<NoteValue>['work'] = async (sql, newest) => {
    expectedVersionId ??= newest?.id ?? null;
    if (newest?.id !== expectedVersionId) {
      return { status: 'refused', refusal: { code: 'stale_version', message: 'Stale.' } };
    }
    // The repeat is sent while the first save holds the lock, and is waiting before it commits.
    repeat ??= runMutation(database, clock, request);
    await waitUntilBlocked(sql);
    await insertNextVersion(sql, projectId, 2);
    return { status: 'done', projectId, value: { note: 'a' } };
  };
  const request = noteRequest(projectId, 'a', { work });
  assert.deepEqual(await runMutation(database, clock, request), { status: 'committed', value: { note: 'a' }, replayed: false });
  assert.deepEqual(await repeat, { status: 'committed', value: { note: 'a' }, replayed: true });
});

test('one id with the same content but another operation is refused', async () => {
  const request = noteRequest(projectId, 'a');
  await runMutation(database, clock, request);
  const outcome = await runMutation(database, clock, { ...request, operation: 'other' });
  assert.ok(outcome.status === 'refused' && outcome.refusal.code === 'mutation_reused');
});
