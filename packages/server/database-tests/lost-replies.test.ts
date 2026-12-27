// What a save says when the database goes silent. Each `write` below plays one attempt.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { ConnectionLostError } from '../src/db/database.ts';
import type { Database } from '../src/db/database.ts';
import { openPgDatabase } from '../src/db/pg-database.ts';
import { runMutation } from '../src/db/run-mutation.ts';
import type { MutationRequest } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import type { Clock } from '../src/ports.ts';
import { countNotes, createNotesTable, noteRequest } from '../src/testing/note-requests.ts';
import type { NoteValue } from '../src/testing/note-requests.ts';
import { insertProject } from '../src/testing/saved-rows.ts';
import { startServerThatIsStartingUp } from '../src/testing/server-starting-up.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const clock: Clock = { now: () => new Date('2026-01-02T03:04:05Z') };

let testDatabase: TestDatabase;
let database: Database;
let request: MutationRequest<NoteValue>;
let projectId: string;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  database = testDatabase.database;
  await createNotesTable(database);
});
after(() => testDatabase.drop());
beforeEach(async () => {
  projectId = await insertProject(database);
  request = noteRequest(projectId, 'a');
});

const replyLostAfterCommit: Database['write'] = async (work) => {
  await database.write(work);
  throw new ConnectionLostError('lost', true);
};
const lostDuringCommit: Database['write'] = async () => { throw new ConnectionLostError('lost', true); };
const neverReached: Database['write'] = async () => { throw new ConnectionLostError('lost', false); };

// The real database, except that the first attempts go through the given functions.
function withAttempts(...attempts: Database['write'][]): Database {
  return { ...database, write: (work) => (attempts.shift() ?? database.write)(work) };
}

test('a reply lost after COMMIT is recovered', async () => {
  const outcome = await runMutation(withAttempts(replyLostAfterCommit), clock, request);
  assert.deepEqual(outcome, { status: 'committed', value: { note: 'a' }, replayed: true });
  assert.equal(await countNotes(database, projectId), 1);
});

test('a COMMIT that never arrived is sent again', async () => {
  const outcome = await runMutation(withAttempts(lostDuringCommit), clock, request);
  assert.deepEqual(outcome, { status: 'committed', value: { note: 'a' }, replayed: false });
});

test('a database that stays away after COMMIT is unknown', async () => {
  const outcome = await runMutation(withAttempts(lostDuringCommit, neverReached, neverReached), clock, request);
  assert.deepEqual(outcome, { status: 'unknown', mutationId: request.mutationId });
});

test('a database that was never reached is unavailable', async () => {
  assert.deepEqual(await runMutation(withAttempts(neverReached, neverReached, neverReached), clock, request), { status: 'unavailable' });
  assert.equal((await runMutation(withAttempts(neverReached, neverReached), clock, request)).status, 'committed');
});

test('a server that is starting again does not turn "not known" into "not saved"', async () => {
  const startingUp = await startServerThatIsStartingUp();
  const restarted = openPgDatabase(startingUp.url);
  try {
    const attempts = [replyLostAfterCommit, restarted.write, restarted.write];
    assert.deepEqual(await runMutation(withAttempts(...attempts), clock, request), { status: 'unknown', mutationId: request.mutationId });
    assert.deepEqual(await runMutation(restarted, clock, request), { status: 'unavailable' });
  } finally {
    await restarted.close();
    await startingUp.stop();
  }
});

test('another error after a lost COMMIT leaves the result unknown', async () => {
  const failing: Database['write'] = async () => { throw new Error('out of memory'); };
  const busy: Database['write'] = async () => { throw Object.assign(new Error('waited too long'), { code: '55P03' }); };
  const outcome = await runMutation(withAttempts(lostDuringCommit, failing, busy), clock, request);
  assert.deepEqual(outcome, { status: 'unknown', mutationId: request.mutationId });
});

test('after a lost COMMIT a refusal counts only when it was decided under the project lock', async () => {
  const refusal = { code: 'stale_version' as const, message: 'Stale.' };
  const refused = { ...request, work: async () => ({ status: 'refused' as const, refusal }) };
  assert.deepEqual(await runMutation(withAttempts(lostDuringCommit), clock, refused), { status: 'refused', refusal });
  for (const lockProjectId of [null, randomUUID()]) {
    const outcome = await runMutation(withAttempts(lostDuringCommit), clock, { ...refused, lockProjectId });
    assert.equal(outcome.status, 'unknown');
  }
});

test('an error in answer to COMMIT itself is a definite failure', async () => {
  let writes = 0;
  const counting: Database = { ...database, write: (work) => { writes += 1; return database.write(work); } };
  // A project without a version is only noticed at COMMIT.
  const work: MutationRequest<NoteValue>['work'] = async (sql) => {
    await sql.query("INSERT INTO projects VALUES ($1, $2, 'Review', 1, now(), now())", [LOCAL_PRINCIPAL.workspaceId, randomUUID()]);
    return request.work(sql, null);
  };
  await assert.rejects(runMutation(counting, clock, { ...request, work }), { constraint: 'projects_head_exists' });
  assert.equal(writes, 1);
  assert.equal(await countNotes(database, projectId), 0);
});
