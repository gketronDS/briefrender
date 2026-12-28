import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { LOCAL_PRINCIPAL, objectKey } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { createSampleProject, sampleVersion, writeLocalFile } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';
import { fileCheckTask } from '../src/upkeep/file-check-task.ts';

const NEVER = new AbortController().signal;

let testDatabase: TestDatabase;
let sample: SampleProject;
before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});

test('the check goes on where it was, rests a day after the last file, and then starts again', async () => {
  const projectOf = new Map<string, string>();
  for (const name of ['a', 'b']) {
    const picture = await writeLocalFile(sample.folder, `assets/${name}.png`, `picture ${name}`);
    const created = await createProject(sample.services, LOCAL_PRINCIPAL, { name, prepared: sampleVersion(picture), original: null });
    assert.ok(created.status === 'committed');
    projectOf.set(picture.sha256, created.value.projectId);
    await rm(join(sample.folder, 'store', objectKey(LOCAL_PRINCIPAL.workspaceId, picture.sha256)));
  }
  const lines: string[] = [];
  const task = fileCheckTask(sample.services, (line) => lines.push(line), { maxFiles: 1, maxBytes: 1_000_000 });
  const waits = [];
  for (let step = 0; step < 4; step += 1) {
    waits.push((await task.step(NEVER)).waitMs);
  }
  const [firstFile, secondFile] = [...projectOf.keys()].sort();
  const lineOf = (sha256: string) => `Stored file ${sha256} is missing (used by ${projectOf.get(sha256)}).`;
  assert.deepEqual(lines, [lineOf(firstFile), lineOf(secondFile), lineOf(firstFile)]);
  const minute = 60_000;
  assert.deepEqual(waits, [minute, minute, 24 * 60 * minute, minute]);
});
