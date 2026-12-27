import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_PRINCIPAL, ObjectStoreError } from '../../../packages/server/src/ports.ts';
import { listVersions } from '../../../packages/server/src/projects/list-projects.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { saveFolder } from '../src/project-save.ts';
import { folderState } from '../src/project-status.ts';
import { openCopy, useSavedJob } from '../src/testing/project-fixture.ts';
import { changeJson, changePlan, unreachable } from '../src/testing/project-jobs.ts';

const job = useSavedJob();

const save = (folder: string, services: ProjectServices = job.services) => saveFolder(services, LOCAL_PRINCIPAL, folder);

async function savedNumber(folder: string, services?: ProjectServices): Promise<number> {
  const result = await save(folder, services);
  assert.ok(result.status === 'saved', JSON.stringify(result));
  assert.equal(result.linkProblem, null);
  return result.versionNumber;
}

const versionCount = async () => (await listVersions(job.services, LOCAL_PRINCIPAL, job.first.projectId)).length;

// Every file of the folder with its contents.
async function contentsOf(folder: string): Promise<Record<string, string>> {
  const contents: Record<string, string> = {};
  for (const name of await readdir(folder, { recursive: true })) {
    const path = join(folder, name);
    contents[name] = (await stat(path)).isFile() ? await readFile(path, 'base64') : 'folder';
  }
  return contents;
}

test('a change becomes the next version, and the folder is then saved', async () => {
  await changePlan(job.folder, 'Second');
  assert.equal(await savedNumber(job.folder), 2);
  await changePlan(job.folder, 'Third');
  await changeJson(join(job.folder, 'deck.json'), (deck) => { deck.note = 'new'; });
  assert.equal(await savedNumber(job.folder), 3);
  const state = await folderState(job.services, LOCAL_PRINCIPAL, job.folder);
  assert.ok(state.status === 'known');
  assert.deepEqual([state.state.changed, state.state.versionNumber, state.state.headVersion], [[], 3, 3]);
  assert.equal(await readFile(join(await openCopy(job), 'plan.json'), 'utf8'), await readFile(join(job.folder, 'plan.json'), 'utf8'));
});

test('nothing changed makes no version, also when the project has gone on', async () => {
  const other = await openCopy(job);
  await changePlan(other, 'Elsewhere');
  await savedNumber(other);
  const before = await contentsOf(job.folder);
  const result = await save(job.folder);
  assert.ok(result.status === 'unchanged');
  assert.deepEqual([result.versionNumber, result.headVersion], [1, 2]);
  assert.deepEqual(await contentsOf(job.folder), before);
});

test('a stale save changes no file, and names both versions and what changed', async () => {
  const other = await openCopy(job);
  await changePlan(other, 'Elsewhere');
  await savedNumber(other);
  await changePlan(job.folder, 'Here');
  const before = await contentsOf(job.folder);
  const result = await save(job.folder);
  assert.ok(result.status === 'refused');
  const { code, message, newest, changedPaths } = result.refusal;
  assert.equal(code, 'stale_version');
  assert.equal(message, 'Not saved: the project is now at version 2 (changed: "/outline"), and your copy started from version 1.');
  assert.deepEqual([newest?.number, changedPaths], [2, ['/outline']]);
  assert.deepEqual(await contentsOf(job.folder), before);
  assert.equal(await versionCount(), 2);
});

test('a refusal or a failed upload says not saved and changes no file', async () => {
  await changePlan(job.folder, 'Second');
  const before = await contentsOf(job.folder);
  const silent = await save(job.folder, unreachable(job.services));
  assert.ok(silent.status === 'refused');
  assert.equal(silent.refusal.code, 'database_unavailable');

  await changeJson(join(job.folder, 'deck.json'), (deck) => { deck.note = 'new'; });
  const changed = await contentsOf(job.folder);
  const putFile = async () => { throw new ObjectStoreError('storage_failed', 'The file could not be copied (ENOSPC).'); };
  const full = await save(job.folder, { ...job.services, objects: { ...job.services.objects, putFile } });
  assert.ok(full.status === 'refused');
  assert.equal(full.refusal.code, 'storage_failed');
  assert.deepEqual(await contentsOf(job.folder), changed);
  assert.deepEqual({ ...changed, 'deck.json': '' }, { ...before, 'deck.json': '' });
  assert.equal(await versionCount(), 1);
});
