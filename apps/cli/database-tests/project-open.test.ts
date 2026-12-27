import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import { createSampleProject } from '../../../packages/server/src/testing/sample-project.ts';
import type { SampleProject } from '../../../packages/server/src/testing/sample-project.ts';
import { createTestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import type { TestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import { MARKER_PICTURE_16X9, MARKER_PICTURE_4X3 } from '../../media-executor/src/testing/marker-job.ts';
import { createFromFolder } from '../src/project-create.ts';
import { readProjectLink } from '../src/project-link.ts';
import { openIntoFolder } from '../src/project-open.ts';
import { writePptxJob } from '../src/testing/project-jobs.ts';

let testDatabase: TestDatabase;
let sample: SampleProject;
let job: string;
let projectId: string;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
  job = join(sample.folder, 'job');
  await writePptxJob(job);
  const created = await createFromFolder(sample.services, LOCAL_PRINCIPAL, { folder: job, name: 'Talk', originalPath: null });
  assert.ok(created.status === 'created');
  projectId = created.version.projectId;
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});

// A folder of its own for each test, to see what is left in it.
async function newPlace(): Promise<{ place: string; folder: string }> {
  const place = join(sample.folder, randomUUID());
  await mkdir(place);
  return { place, folder: join(place, 'opened') };
}

const open = (folder: string) => openIntoFolder(sample.services, LOCAL_PRINCIPAL, { projectId, folder });

test('the opened files are the same bytes, and the folder knows its project', async () => {
  const { place, folder } = await newPlace();
  const opened = await open(folder);
  assert.ok(opened.status === 'opened');
  assert.deepEqual([opened.name, opened.version.versionNumber, opened.headVersion, opened.original], ['Talk', 1, 1, 'not_kept']);
  for (const name of ['deck.json', 'plan.json', MARKER_PICTURE_16X9, MARKER_PICTURE_4X3]) {
    assert.deepEqual(await readFile(join(folder, name)), await readFile(join(job, name)), name);
  }
  assert.deepEqual(await readProjectLink(folder), await readProjectLink(job));
  assert.deepEqual(await readdir(place), ['opened']);
});
