import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import { getOriginal } from '../../../packages/server/src/projects/get-original.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { addOriginal } from '../src/project-original.ts';
import { folderState } from '../src/project-status.ts';
import { useSavedJob } from '../src/testing/project-fixture.ts';
import { losingAnswers, unreachable } from '../src/testing/project-jobs.ts';

const job = useSavedJob();

const add = (originalPath: string, services: ProjectServices = job.services) => (
  addOriginal(services, LOCAL_PRINCIPAL, { folder: job.folder, originalPath }));

test('the original is added later, as often as you like, and makes no version', async () => {
  assert.equal((await add(job.originalPath, losingAnswers(job.services))).status, 'unknown');
  for (let round = 1; round <= 2; round += 1) {
    assert.deepEqual(await add(job.originalPath), { status: 'kept', fileName: 'talk.pptx' });
  }
  const state = await folderState(job.services, LOCAL_PRINCIPAL, job.folder);
  assert.ok(state.status === 'known');
  assert.deepEqual([state.state.notKept.original, state.state.headVersion], ['kept', 1]);
  const copy = join(job.scratch, 'copy.pptx');
  await getOriginal(job.services, LOCAL_PRINCIPAL, { projectId: job.first.projectId, destinationPath: copy });
  assert.deepEqual(await readFile(copy), await readFile(job.originalPath));
});

test('another file, a missing file, a silent database and a folder without a project are refused', async () => {
  const codeOf = async (...input: Parameters<typeof add>) => {
    const result = await add(...input);
    return result.status === 'refused' ? result.refusal.code : result.status;
  };
  assert.equal(await codeOf(join(job.folder, 'plan.json')), 'original_mismatch');
  assert.equal(await codeOf(join(job.folder, 'missing.pptx')), 'file_missing');
  assert.equal(await codeOf(job.originalPath, unreachable(job.services)), 'database_unavailable');
  await rm(join(job.folder, 'project.json'));
  assert.equal(await codeOf(job.originalPath), 'not_linked');
});
