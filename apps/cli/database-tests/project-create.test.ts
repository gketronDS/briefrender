import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import { getOriginal } from '../../../packages/server/src/projects/get-original.ts';
import { listProjects } from '../../../packages/server/src/projects/list-projects.ts';
import { openProject } from '../../../packages/server/src/projects/open-project.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { saveVersion } from '../../../packages/server/src/projects/save-version.ts';
import { createSampleProject } from '../../../packages/server/src/testing/sample-project.ts';
import type { SampleProject } from '../../../packages/server/src/testing/sample-project.ts';
import { createTestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import type { TestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import { createFromFolder } from '../src/project-create.ts';
import type { CreatedProject } from '../src/project-create.ts';
import { prepareFolder } from '../src/project-folder.ts';
import { readProjectLink } from '../src/project-link.ts';
import { UNAVAILABLE } from '../src/project-outcome.ts';
import { changePlan, changeVoice, losingAnswers, unreachable, writePptxJob } from '../src/testing/project-jobs.ts';

let testDatabase: TestDatabase;
let sample: SampleProject;
let folder: string;
let originalPath: string;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});
beforeEach(async () => {
  folder = join(sample.folder, randomUUID());
  originalPath = await writePptxJob(folder);
});

const create = (changes: { name?: string; originalPath?: string } = {}, services: ProjectServices = sample.services) => (
  createFromFolder(services, LOCAL_PRINCIPAL, { folder, name: null, originalPath: null, ...changes }));

function created(result: Awaited<ReturnType<typeof create>>): CreatedProject {
  assert.ok(result.status === 'created', JSON.stringify(result));
  return result;
}

test('create saves the folder under its own name, links it, and names what is not kept', async () => {
  await writeFile(join(folder, 'video.mp4'), 'x');
  await mkdir(join(folder, 'voice'));
  await writeFile(join(folder, 'voice/unused.wav'), 'x');
  const result = created(await create());
  assert.deepEqual(result.notKept, { files: ['video.mp4'], voiceFiles: ['voice/unused.wav'], original: 'not_kept' });
  assert.deepEqual([result.alreadyAtVersion, result.linkProblem], [null, null]);
  const { projectId, versionId } = result.version;
  assert.deepEqual(await readProjectLink(folder), { status: 'linked', link: { projectId, versionNumber: 1, versionId, voiceTrackId: null, pending: null } });
  const opened = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId });
  assert.ok(opened.status === 'opened');
  assert.equal(opened.project.name, folder.split('/').at(-1));
  assert.equal(opened.project.planText, await readFile(join(folder, 'plan.json'), 'utf8'));
});

test('create keeps the original when it is given, and refuses another file', async () => {
  const result = created(await create({ name: 'With its original', originalPath }));
  assert.equal(result.notKept.original, 'kept');
  const copy = join(sample.folder, 'copy.pptx');
  assert.equal((await getOriginal(sample.services, LOCAL_PRINCIPAL, { projectId: result.version.projectId, destinationPath: copy })).status, 'copied');
  assert.deepEqual(await readFile(copy), await readFile(originalPath));

  await rm(join(folder, 'project.json'));
  const other = await create({ originalPath: join(folder, 'deck.json') });
  assert.ok(other.status === 'refused');
  assert.equal(other.refusal.code, 'original_mismatch');
});

test('create keeps the voice; a repeat without project.json finds it, and one that cannot be kept is no failed create', async () => {
  await changeVoice(folder, 'Ann');
  const name = randomUUID();
  const first = created(await create({ name }));
  assert.ok(first.voice.track.status === 'kept' && first.voice.clips.status === 'kept');
  assert.deepEqual([first.voice.track.number, first.voice.clips.added], [1, 2]);
  const link = await readProjectLink(folder);
  await rm(join(folder, 'project.json'));
  assert.equal(created(await create({ name })).voice.track.status, 'unchanged');
  assert.deepEqual(await readProjectLink(folder), link, 'the folder knows its track again');

  await rm(join(folder, 'project.json'));
  await writeFile(join(folder, 'voice.json'), '{}');
  const broken = created(await create());
  assert.equal(broken.voice.track.status, 'refused');
  assert.equal((await readProjectLink(folder)).status, 'linked');
});

test('a folder that belongs to a project is refused', async () => {
  created(await create());
  const again = await create();
  assert.ok(again.status === 'refused');
  assert.equal(again.refusal.code, 'already_linked');
});

test('a lost answer is not known; the same command then finds the one project, and its newest version', async () => {
  const name = randomUUID();
  const lost = await create({ name }, losingAnswers(sample.services));
  assert.equal(lost.status, 'unknown');
  assert.equal((await readProjectLink(folder)).status, 'none');
  const copy = `${folder}-copy`;
  await cp(folder, copy, { recursive: true });
  const { version, alreadyAtVersion } = created(await create({ name }));
  assert.equal(alreadyAtVersion, 1);

  await changePlan(folder, 'Changed');
  const ready = await prepareFolder(folder);
  assert.ok(ready.status === 'ready');
  await saveVersion(sample.services, LOCAL_PRINCIPAL, { projectId: version.projectId, expectedVersionId: version.versionId, prepared: ready.prepared });
  folder = copy;
  const repeated = created(await create({ name }));
  assert.deepEqual([repeated.version, repeated.alreadyAtVersion], [version, 2]);
  const projects = await listProjects(sample.services, LOCAL_PRINCIPAL, { limit: 100, offset: 0 });
  assert.equal(projects.filter((project) => project.name === name).length, 1);
});

test('a database that cannot be reached leaves the folder as it was', async () => {
  const before = await readdir(folder);
  const result = await create({}, unreachable(sample.services));
  assert.deepEqual(result, { status: 'refused', refusal: { code: 'database_unavailable', message: UNAVAILABLE } });
  assert.deepEqual(await readdir(folder), before);
});
