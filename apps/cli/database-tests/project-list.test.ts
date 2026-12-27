import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { findUnsafeCharacter } from '../../../packages/contracts/src/testing/unsafe-characters.ts';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import { createFromFolder } from '../src/project-create.ts';
import { listLines, versionLines } from '../src/project-list.ts';
import { saveFolder } from '../src/project-save.ts';
import { useSavedJob } from '../src/testing/project-fixture.ts';
import { changePlan } from '../src/testing/project-jobs.ts';

const job = useSavedJob();

test('the list names each project, with its size and its newest version', async () => {
  await rm(join(job.folder, 'project.json'));
  const created = await createFromFolder(job.services, LOCAL_PRINCIPAL, { folder: job.folder, name: `Talk \u001b[31m ${randomUUID()}`, originalPath: job.originalPath });
  assert.ok(created.status === 'created');
  const lines = await listLines(job.services, LOCAL_PRINCIPAL);
  const line = lines.find((candidate) => candidate.startsWith(created.version.projectId)) ?? assert.fail(lines.join('\n'));
  assert.match(line, /^\S+ {2}version 1, 2026-01-02 03:04 UTC, 3 scenes, 8\.0 s, original kept {2}"Talk \\u001b\[31m /);
  assert.equal(findUnsafeCharacter(lines.join('')), null);
});

test('no more than a page of projects is listed, and that is said', async () => {
  const lines = await listLines(job.services, LOCAL_PRINCIPAL, 1);
  assert.equal(lines.length, 2);
  assert.equal(lines[1], 'Only the 1 projects that changed last are listed.');
});

test('the newest version comes first, with what changed, and a cut list says so', async () => {
  await changePlan(job.folder, 'Second');
  await saveFolder(job.services, LOCAL_PRINCIPAL, job.folder);
  const { projectId } = job.first;
  assert.deepEqual(await versionLines(job.services, LOCAL_PRINCIPAL, projectId), [
    'version 2  2026-01-02 03:04 UTC  saved: "/outline"', 'version 1  2026-01-02 03:04 UTC  created',
  ]);
  assert.deepEqual(await versionLines(job.services, LOCAL_PRINCIPAL, projectId, 1), [
    'version 2  2026-01-02 03:04 UTC  saved: "/outline"', 'Only the newest 1 versions are listed.',
  ]);
  assert.equal(await versionLines(job.services, LOCAL_PRINCIPAL, randomUUID()), null);
});
