import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { ConnectionLostError } from '../src/db/database.ts';
import type { Database } from '../src/db/database.ts';
import type { MutationOutcome } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { storedObject } from '../src/projects/project-services.ts';
import type { ProjectServices } from '../src/projects/project-services.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { countRows } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const NOTHING_SAVED = { projects: 0, project_versions: 0, decks: 0, deck_files: 0, objects: 0, mutation_receipts: 0 };
const ONE_PROJECT = { projects: 1, project_versions: 1, decks: 1, deck_files: 1, objects: 1, mutation_receipts: 1 };

let testDatabase: TestDatabase;
let sample: SampleProject;
let services: ProjectServices;

beforeEach(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
  services = sample.services;
});
afterEach(async () => {
  await sample.remove();
  await testDatabase.drop();
});

function create(changes: Partial<Parameters<typeof createProject>[2]> = {}, principal = LOCAL_PRINCIPAL): Promise<MutationOutcome<VersionRef>> {
  return createProject(services, principal, { name: 'Review', prepared: sampleVersion(sample.picture), original: null, ...changes });
}

function committed(outcome: MutationOutcome<VersionRef>): { value: VersionRef; replayed: boolean } {
  assert.ok(outcome.status === 'committed', JSON.stringify(outcome));
  return outcome;
}

function refusalCode(outcome: MutationOutcome<VersionRef>): string {
  return outcome.status === 'refused' ? outcome.refusal.code : outcome.status;
}

const rows = () => countRows(testDatabase.database, Object.keys(NOTHING_SAVED));

test('creates version 1 and stores its files', async () => {
  const { value, replayed } = committed(await create({ name: ' Review ' }));
  assert.deepEqual([value.versionNumber, replayed], [1, false]);
  const saved = await testDatabase.database.readSnapshot((sql) => sql.query(
    `SELECT project.name, project.head_version, version.id, version.reason, version.changed_paths, version.created_at
     FROM projects AS project JOIN project_versions AS version ON version.project_id = project.id WHERE project.id = $1`,
    [value.projectId],
  ));
  assert.deepEqual(saved, [{ name: 'Review', head_version: 1, id: value.versionId, reason: 'created', changed_paths: [], created_at: services.clock.now() }]);
  assert.equal(await services.objects.has(storedObject(LOCAL_PRINCIPAL, sample.picture)), true);
  assert.deepEqual(await rows(), ONE_PROJECT);
});

test('creating twice gives one project, and another name another project', async () => {
  const first = committed(await create());
  assert.deepEqual(committed(await create()), { ...first, replayed: true });
  assert.deepEqual(await rows(), ONE_PROJECT);
  const second = committed(await create({ name: 'Copy' }));
  assert.notEqual(second.value.projectId, first.value.projectId);
});

test('two at the same moment give one project', async () => {
  const outcomes = (await Promise.all([create(), create()])).map(committed);
  assert.deepEqual(outcomes[0].value, outcomes[1].value);
  assert.deepEqual(outcomes.map((outcome) => outcome.replayed).sort(), [false, true]);
  assert.deepEqual(await rows(), ONE_PROJECT);
});

test('another person with the same content gets their own project', async () => {
  const mine = committed(await create());
  const theirs = committed(await create({}, { ...LOCAL_PRINCIPAL, actor: 'colleague' }));
  assert.equal(theirs.replayed, false);
  assert.notEqual(theirs.value.projectId, mine.value.projectId);
});

test('a request id that is reused for different content is refused', async () => {
  const first = committed(await create({ mutationId: 'id-1' }));
  assert.deepEqual(committed(await create({ mutationId: 'id-1' })), { ...first, replayed: true });
  assert.equal(refusalCode(await create({ mutationId: 'id-1', name: 'Other' })), 'mutation_reused');
  const otherPlan = sampleVersion(sample.picture, { plan: { outline: 'Other' } });
  assert.equal(refusalCode(await create({ mutationId: 'id-1', prepared: otherPlan })), 'mutation_reused');
  assert.deepEqual(await rows(), ONE_PROJECT);
});

test('a bad name is refused before anything is stored', async () => {
  assert.equal(refusalCode(await create({ name: '  ' })), 'invalid_name');
  assert.equal(await services.objects.has(storedObject(LOCAL_PRINCIPAL, sample.picture)), false);
  assert.deepEqual(await rows(), NOTHING_SAVED);
});

test('a failed upload saves nothing', async () => {
  const objects = { ...services.objects, putFile: async () => { throw new Error('disk full'); } };
  services = { ...services, objects };
  await assert.rejects(create(), /disk full/);
  assert.deepEqual(await rows(), NOTHING_SAVED);
});

test('a lost COMMIT is unknown until the same request is sent again', async () => {
  const { database } = testDatabase;
  const savesThenGoesSilent: Database['write'] = async (work) => {
    await database.write(work);
    throw new ConnectionLostError('lost', true);
  };
  const silent = { ...services, database: { ...database, write: savesThenGoesSilent } };
  const input = { name: 'Review', prepared: sampleVersion(sample.picture), original: null, mutationId: 'id-1' };
  assert.deepEqual(await createProject(silent, LOCAL_PRINCIPAL, input), { status: 'unknown', mutationId: 'id-1' });
  assert.equal(committed(await create({ mutationId: 'id-1' })).replayed, true);
  assert.deepEqual(await rows(), ONE_PROJECT);
});
