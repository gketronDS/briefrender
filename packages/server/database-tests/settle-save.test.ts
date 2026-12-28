import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { ConnectionLostError } from '../src/db/database.ts';
import { openPgDatabase } from '../src/db/pg-database.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { saveRequest, saveVersion, settleSave } from '../src/projects/save-version.ts';
import type { VersionToSave } from '../src/projects/save-version.ts';
import { createSampleProject, sampleVersion } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { waitUntilBlocked } from '../src/testing/saved-rows.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

let testDatabase: TestDatabase;
let sample: SampleProject;
let input: VersionToSave;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});
beforeEach(async () => {
  const created = await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared: sampleVersion(sample.picture), original: null });
  assert.ok(created.status === 'committed');
  const { projectId, versionId } = created.value;
  input = { projectId, expectedVersionId: versionId, prepared: sampleVersion(sample.picture, { plan: { outline: 'Changed' } }) };
});

const noted = () => ({ projectId: input.projectId, mutationId: saveRequest(LOCAL_PRINCIPAL, input).mutationId });

test('a save is found by the id that was noted before it was sent', async () => {
  assert.deepEqual(await settleSave(sample.services, LOCAL_PRINCIPAL, noted()), { status: 'not_saved' });
  const saved = await saveVersion(sample.services, LOCAL_PRINCIPAL, input);
  assert.ok(saved.status === 'committed');
  assert.deepEqual(await settleSave(sample.services, LOCAL_PRINCIPAL, noted()), { status: 'saved', version: saved.value });
});

test('another person, another project and another kind of request do not find it', async () => {
  await saveVersion(sample.services, LOCAL_PRINCIPAL, input);
  const colleague = { ...LOCAL_PRINCIPAL, actor: 'colleague' };
  assert.deepEqual(await settleSave(sample.services, colleague, noted()), { status: 'not_saved' });
  const other = await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared: input.prepared, original: null, mutationId: 'creating' });
  assert.ok(other.status === 'committed');
  const { projectId } = other.value;
  assert.deepEqual(await settleSave(sample.services, LOCAL_PRINCIPAL, { ...noted(), projectId }), { status: 'not_saved' });
  assert.deepEqual(await settleSave(sample.services, LOCAL_PRINCIPAL, { projectId, mutationId: 'creating' }), { status: 'not_saved' });
  for (const unknownId of [randomUUID(), 'not-an-id']) {
    const unknown = await settleSave(sample.services, LOCAL_PRINCIPAL, { ...noted(), projectId: unknownId });
    assert.ok(unknown.status === 'refused');
    assert.equal(unknown.refusal.code, 'project_not_found');
  }
});

test('settling waits for a save that is still running, and then finds it', async () => {
  let settling: ReturnType<typeof settleSave> | undefined;
  const { write } = sample.services.database;
  // The save stops just before its COMMIT, until the other one waits for the project.
  const slow = { ...sample.services.database, write: <T>(work: Parameters<typeof write<T>>[0]) => write<T>(async (sql) => {
    const value = await work(sql);
    settling = settleSave(sample.services, LOCAL_PRINCIPAL, noted());
    await waitUntilBlocked(sql);
    return value;
  }) };
  assert.equal((await saveVersion({ ...sample.services, database: slow }, LOCAL_PRINCIPAL, input)).status, 'committed');
  assert.equal((await settling)?.status, 'saved');
});

test('a project that stays busy, and a database that is silent, settle nothing', async () => {
  const impatient = openPgDatabase(testDatabase.url, { lockMs: 50 });
  const busy = await testDatabase.database.write(async (sql) => {
    await sql.query('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [input.projectId]);
    return settleSave({ ...sample.services, database: impatient }, LOCAL_PRINCIPAL, noted());
  });
  await impatient.close();
  assert.ok(busy.status === 'refused');
  assert.equal(busy.refusal.code, 'project_busy');

  const silent = { ...sample.services.database, write: async () => { throw new ConnectionLostError('lost', true); } };
  assert.deepEqual(await settleSave({ ...sample.services, database: silent }, LOCAL_PRINCIPAL, noted()), { status: 'unavailable' });
});
