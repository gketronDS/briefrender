import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import { getOriginal } from '../../../packages/server/src/projects/get-original.ts';
import { openProject } from '../../../packages/server/src/projects/open-project.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { createSampleProject } from '../../../packages/server/src/testing/sample-project.ts';
import type { SampleProject } from '../../../packages/server/src/testing/sample-project.ts';
import { createTestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import type { TestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import { createFromFolder } from '../src/project-create.ts';
import type { CreatedProject } from '../src/project-create.ts';
import { readProjectLink } from '../src/project-link.ts';
import { writePptxJob } from '../src/testing/project-jobs.ts';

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
  await writeFile(join(folder, 'voice.json'), '{}');
  const result = created(await create());
  assert.deepEqual(result.notKept, { files: ['voice.json'], original: 'not_kept' });
  assert.deepEqual([result.alreadyAtVersion, result.linkProblem], [null, null]);
  const { projectId, versionId } = result.version;
  assert.deepEqual(await readProjectLink(folder), { status: 'linked', link: { projectId, versionNumber: 1, versionId, pending: null } });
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

test('a folder that belongs to a project is refused', async () => {
  created(await create());
  const again = await create();
  assert.ok(again.status === 'refused');
  assert.equal(again.refusal.code, 'already_linked');
});
