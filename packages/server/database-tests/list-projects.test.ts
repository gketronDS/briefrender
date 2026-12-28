import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import type { Principal } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import type { NewProject } from '../src/projects/create-project.ts';
import { listProjects, listVersions } from '../src/projects/list-projects.ts';
import type { ProjectServices } from '../src/projects/project-services.ts';
import { saveVersion } from '../src/projects/save-version.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { sampleScene } from '../src/testing/sample-documents.ts';
import { createSampleProject, sampleVersion, writeOriginal } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

let testDatabase: TestDatabase;
let sample: SampleProject;
let services: ProjectServices;
let minutes = 0;
// A new workspace for each test, so that its list holds only its own projects.
let principal: Principal;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
  const eachTimeLater = () => new Date(Date.UTC(2026, 0, 1, 0, minutes += 1));
  services = { ...sample.services, clock: { now: eachTimeLater } };
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});
beforeEach(async () => {
  principal = { ...LOCAL_PRINCIPAL, workspaceId: randomUUID() };
  await testDatabase.database.write((sql) => sql.query("INSERT INTO workspaces VALUES ($1, 'Test', now())", [principal.workspaceId]));
});

async function create(name: string, changes: Partial<NewProject> = {}): Promise<VersionRef> {
  const outcome = await createProject(services, principal, { name, prepared: sampleVersion(sample.picture), original: null, ...changes });
  assert.ok(outcome.status === 'committed', JSON.stringify(outcome));
  return outcome.value;
}

async function save(from: VersionRef, plan: Record<string, unknown>): Promise<VersionRef> {
  const input = { projectId: from.projectId, expectedVersionId: from.versionId, prepared: sampleVersion(sample.picture, { plan }) };
  const outcome = await saveVersion(services, principal, input);
  assert.ok(outcome.status === 'committed', JSON.stringify(outcome));
  return outcome.value;
}

const list = (page = { limit: 100, offset: 0 }) => listProjects(services, principal, page);

test('projects are listed with their newest version, the last changed first', async () => {
  const older = await create('Older');
  const newer = await create('Newer');
  assert.deepEqual((await list()).map((project) => project.name), ['Newer', 'Older']);
  await save(older, { scenes: [sampleScene('s1')], total_duration: 4.25 });
  const [first, second] = await list();
  assert.ok(first.updatedAt > second.updatedAt);
  assert.deepEqual({ ...first, updatedAt: null }, {
    id: older.projectId, name: 'Older', headVersion: 2, updatedAt: null, sceneCount: 1, totalSeconds: 4.25, hasOriginal: false,
  });
  assert.deepEqual([second.id, second.headVersion, second.sceneCount, second.totalSeconds], [newer.projectId, 1, 3, 12]);
});

test('a project without a plan has no scene count and no length', async () => {
  await create('No plan', { prepared: sampleVersion(sample.picture, { plan: null }) });
  const [project] = await list();
  assert.deepEqual([project.sceneCount, project.totalSeconds], [null, null]);
});

test('a project with its original says so', async () => {
  const { original, source } = await writeOriginal(sample.folder, 'review.pptx');
  await create('With original', { prepared: sampleVersion(sample.picture, { deck: { source } }), original });
  assert.equal((await list())[0].hasOriginal, true);
});

// PostgreSQL can store these texts, but its json operators refuse a document that holds them.
test('a plan with characters that PostgreSQL cannot read does not break the list', async () => {
  const narration = { text: 'a\0b \ud800 \\u0000 \\' };
  const plan = { scenes: [sampleScene('s1', { narration }), sampleScene('s2')], total_duration: 8, 'sce\\nes': 1, '\0total_duration': 9 };
  await create('Odd', { prepared: sampleVersion(sample.picture, { plan }) });
  const [project] = await list();
  assert.deepEqual([project.sceneCount, project.totalSeconds], [2, 8]);
});

test('a page has at most 100 projects and starts where it is asked to', async () => {
  await testDatabase.database.write(async (sql) => {
    await sql.query("INSERT INTO projects SELECT $1, gen_random_uuid(), 'p' || n, 1, now(), '2026-01-01'::timestamptz + n * interval '1 day' FROM generate_series(1, 103) AS n", [principal.workspaceId]);
    await sql.query("INSERT INTO decks SELECT workspace_id, id, repeat('a', 64), 'deck-1', '{}', now() FROM projects WHERE workspace_id = $1", [principal.workspaceId]);
    await sql.query(`INSERT INTO project_versions SELECT workspace_id, id, 1, gen_random_uuid(), 'created', repeat('a', 64), NULL, NULL, NULL, NULL, '{}', 'local', now()
      FROM projects WHERE workspace_id = $1`, [principal.workspaceId]);
  });
  const names = async (limit: number, offset: number) => (await list({ limit, offset })).map((project) => project.name);
  assert.equal((await names(1_000, 0)).length, 100);
  assert.deepEqual(await names(2, 1), ['p102', 'p101']);
  assert.deepEqual(await names(100, 101), ['p2', 'p1']);
  assert.deepEqual(await names(-5, -5), ['p103']);
  assert.deepEqual(await names(1, 1e300), []);
  assert.deepEqual(await names(2.5, NaN), ['p103', 'p102']);
});

const versionsOf = (projectId: string, page = { limit: 100, offset: 0 }, by = principal) => listVersions(services, by, projectId, page);

test('versions are listed with what changed, the newest first', async () => {
  const first = await create('History');
  const second = await save(first, { outline: 'Second' });
  const versions = await versionsOf(first.projectId);
  assert.deepEqual(versions.map(({ createdAt, ...version }) => version), [
    { number: 2, id: second.versionId, reason: 'saved', changedPaths: ['/outline'], actor: 'local' },
    { number: 1, id: first.versionId, reason: 'created', changedPaths: [], actor: 'local' },
  ]);
  assert.ok(versions[0].createdAt > versions[1].createdAt);
});

test('a page of versions has at most 100 and starts where it is asked to', async () => {
  const { projectId } = await create('Long history');
  for (let number = 2; number <= 103; number += 1) {
    await testDatabase.database.write(async (sql) => {
      const values = [principal.workspaceId, projectId, number];
      await sql.query(
        `INSERT INTO project_versions (workspace_id, project_id, number, id, reason, deck_sha256, changed_paths, actor, created_at)
         SELECT workspace_id, project_id, $3, gen_random_uuid(), 'saved', deck_sha256, '{}', actor, created_at
         FROM project_versions WHERE workspace_id = $1 AND project_id = $2 AND number = 1`, values);
      await sql.query('UPDATE projects SET head_version = $3 WHERE workspace_id = $1 AND id = $2', values);
    });
  }
  const numbers = async (limit: number, offset: number) => (await versionsOf(projectId, { limit, offset })).map((version) => version.number);
  assert.equal((await numbers(1_000, 0)).length, 100);
  assert.deepEqual(await numbers(2, 1), [102, 101]);
  assert.deepEqual(await numbers(100, 101), [2, 1]);
  assert.deepEqual(await numbers(-5, NaN), [103]);
});

test("another workspace's projects are absent, and its versions are those of an unknown id", async () => {
  const { projectId } = await create('Private');
  const stranger = { ...principal, workspaceId: randomUUID() };
  assert.deepEqual(await listProjects(services, stranger, { limit: 100, offset: 0 }), []);
  assert.deepEqual(await versionsOf(projectId, undefined, stranger), []);
  for (const unknownId of [randomUUID(), 'not-an-id']) {
    assert.deepEqual(await versionsOf(unknownId), []);
  }
});
