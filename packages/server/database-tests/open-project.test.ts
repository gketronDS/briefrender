import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import type { Principal } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import type { NewProject } from '../src/projects/create-project.ts';
import { openProject } from '../src/projects/open-project.ts';
import type { OpenedProject } from '../src/projects/open-project.ts';
import { prepareVersion } from '../src/projects/prepare-version.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { sampleBriefDeck, samplePlan } from '../src/testing/sample-documents.ts';
import { createSampleProject, sampleVersion, writeLocalFile, writeOriginal } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const STRANGER: Principal = { ...LOCAL_PRINCIPAL, workspaceId: randomUUID() };

let testDatabase: TestDatabase;
let sample: SampleProject;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
  await testDatabase.database.write((sql) => sql.query("INSERT INTO workspaces VALUES ($1, 'Other', now())", [STRANGER.workspaceId]));
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});

async function create(input: Partial<NewProject>): Promise<VersionRef> {
  const outcome = await createProject(sample.services, LOCAL_PRINCIPAL, { name: 'Review', prepared: sampleVersion(sample.picture), original: null, ...input });
  assert.ok(outcome.status === 'committed', JSON.stringify(outcome));
  return outcome.value;
}

async function open(projectId: string): Promise<OpenedProject> {
  const result = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId });
  assert.ok(result.status === 'opened', JSON.stringify(result));
  return result.project;
}

async function storedBytes(project: OpenedProject): Promise<Record<string, string>> {
  const bytes: Record<string, string> = {};
  for (const { path, object } of project.files) {
    const destination = join(sample.folder, randomUUID());
    await sample.services.objects.getFile(object, destination);
    bytes[path] = await readFile(destination, 'utf8');
  }
  return bytes;
}

test('opens exactly what was saved', async () => {
  const prepared = sampleVersion(sample.picture, { deck: { note: 'a\0b \ud800 é', 10: 1.5, 2: 1 }, plan: { revision: 3 } });
  const version = await create({ prepared });
  const project = await open(version.projectId);
  const { files, ...rest } = project;
  assert.deepEqual(rest, { name: 'Review', version, headVersion: 1, hasOriginal: false, deckText: prepared.deckText, planText: prepared.planText, voice: null, paidClips: [], hiddenClips: [] });
  assert.deepEqual(files.map((file) => [file.path, file.object.sizeBytes, file.object.mediaType]), [['assets/a.png', sample.picture.sizeBytes, 'image/png']]);
  assert.deepEqual(await storedBytes(project), { 'assets/a.png': await readFile(sample.picture.sourcePath, 'utf8') });
});

test('a deck without a plan opens without one', async () => {
  const { projectId } = await create({ name: 'No plan', prepared: sampleVersion(sample.picture, { plan: null }) });
  assert.equal((await open(projectId)).planText, null);
});

test('a project made from a brief comes back with its logo', async () => {
  const logo = await writeLocalFile(sample.folder, 'assets/logo.png', 'logo');
  const deckJson = sampleBriefDeck(logo);
  const result = prepareVersion({ deckJson, planJson: samplePlan(), files: [logo] });
  assert.ok(result.status === 'ready');
  const { projectId } = await create({ name: 'From a brief', prepared: result.prepared });
  const project = await open(projectId);
  assert.deepEqual([project.deckText, project.planText], [result.prepared.deckText, result.prepared.planText]);
  assert.deepEqual(JSON.parse(project.deckText), deckJson);
  assert.deepEqual(await storedBytes(project), { 'assets/logo.png': 'logo' });
});

test('an original is mentioned, and its file is neither listed nor read', async () => {
  const { original, source } = await writeOriginal(sample.folder, 'review.pptx');
  const { projectId } = await create({ prepared: sampleVersion(sample.picture, { deck: { source } }), original });
  const noReading = async () => { throw new Error('a stored file was read'); };
  const services = { ...sample.services, objects: { putFile: noReading, getFile: noReading, has: noReading, checkFile: noReading } };
  const result = await openProject(services, LOCAL_PRINCIPAL, { projectId });
  assert.ok(result.status === 'opened');
  assert.equal(result.project.hasOriginal, true);
  assert.deepEqual(result.project.files.map((file) => file.path), ['assets/a.png']);
});

test("an unknown project, a malformed id and another workspace's project look the same", async () => {
  const { projectId } = await create({ name: 'Private' });
  const unknown = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId: randomUUID() });
  assert.deepEqual(unknown, { status: 'refused', refusal: { code: 'project_not_found', message: 'There is no saved project with this id.' } });
  assert.deepEqual(await openProject(sample.services, LOCAL_PRINCIPAL, { projectId: 'not-an-id' }), unknown);
  assert.deepEqual(await openProject(sample.services, STRANGER, { projectId }), unknown);
  assert.deepEqual(await openProject(sample.services, STRANGER, { projectId, versionNumber: 9 }), unknown);
});

test('an unknown version is refused', async () => {
  const { projectId } = await create({ name: 'One version' });
  for (const versionNumber of [2, 0, -1, 1.5, NaN, 2 ** 40]) {
    const result = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId, versionNumber });
    assert.ok(result.status === 'refused' && result.refusal.code === 'version_not_found', String(versionNumber));
  }
});
