import assert from 'node:assert/strict';
import { readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { StatementRefusedError } from '../../../packages/server/src/db/database.ts';
import { LOCAL_PRINCIPAL, ObjectStoreError } from '../../../packages/server/src/ports.ts';
import { listVersions } from '../../../packages/server/src/projects/list-projects.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { createFromFolder } from '../src/project-create.ts';
import { readProjectLink } from '../src/project-link.ts';
import { saveFolder } from '../src/project-save.ts';
import { folderState } from '../src/project-status.ts';
import { openCopy, useSavedJob } from '../src/testing/project-fixture.ts';
import { changeJson, changePlan, losingAnswers, unreachable, withDatabase } from '../src/testing/project-jobs.ts';

const job = useSavedJob();

const save = (folder: string, services: ProjectServices = job.services) => saveFolder(services, LOCAL_PRINCIPAL, folder);

async function savedNumber(folder: string, services?: ProjectServices): Promise<number> {
  const result = await save(folder, services);
  assert.ok(result.status === 'saved', JSON.stringify(result));
  assert.equal(result.linkProblem, null);
  return result.versionNumber;
}

const versionCount = async () => (await listVersions(job.services, LOCAL_PRINCIPAL, job.first.projectId, { limit: 100, offset: 0 })).length;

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

test('a lost answer is not known; the same command then says saved, and makes no second version', async () => {
  await changePlan(job.folder, 'Second');
  assert.equal((await save(job.folder, losingAnswers(job.services))).status, 'unknown');
  const noted = await readProjectLink(job.folder);
  assert.ok(noted.status === 'linked' && noted.link.pending !== null);
  // Still not known: calling it "not saved" would be wrong.
  assert.equal((await save(job.folder, unreachable(job.services))).status, 'unknown');
  assert.equal(await savedNumber(job.folder), 2);
  assert.equal(await versionCount(), 2);
});

test('a save whose answer was lost is recovered, also after another change', async () => {
  await changePlan(job.folder, 'Second');
  await save(job.folder, losingAnswers(job.services));
  await changePlan(job.folder, 'Third');
  assert.equal(await savedNumber(job.folder), 3);
});

test('a missing picture that cannot be stored again makes no version, and is named', async () => {
  await changePlan(job.folder, 'Second');
  await rm(join(job.scratch, 'store'), { recursive: true });
  const putFile = async () => { throw new ObjectStoreError('storage_failed', 'The file could not be copied (ENOSPC).'); };
  const services = { ...job.services, objects: { ...job.services.objects, putFile } };
  const result = await save(job.folder, services);
  assert.ok(result.status === 'refused');
  const message = 'The file "assets/markers-16x9.png" is missing from the objects folder and could not be stored again: The file could not be copied (ENOSPC).';
  assert.deepEqual(result.refusal, { code: 'storage_failed', message });
  assert.equal(await versionCount(), 1);

  await rm(join(job.folder, 'project.json'));
  await createFromFolder(job.services, LOCAL_PRINCIPAL, { folder: job.folder, name: null, originalPath: null });
  await rm(join(job.scratch, 'store'), { recursive: true });
  await rm(join(job.folder, 'project.json'));
  const repeated = await createFromFolder(services, LOCAL_PRINCIPAL, { folder: job.folder, name: null, originalPath: null });
  assert.ok(repeated.status === 'refused');
  assert.match(repeated.refusal.message, /^This project already exists, and this folder is version 1 of it \(.+\)\. The file "assets/);
});

test('while a save is not settled, no other problem is reported as a failed save', async () => {
  await changePlan(job.folder, 'Second');
  await save(job.folder, losingAnswers(job.services));
  const lockPath = join(job.folder, 'plan.json.lock');
  await writeFile(lockPath, '1\n');
  const locked = await save(job.folder);
  await rm(lockPath);
  assert.ok(locked.status === 'refused');
  assert.deepEqual([locked.refusal.code, locked.earlierSave], ['plan_locked', { status: 'not_known' }]);

  const refusing = withDatabase(job.services, { write: async () => { throw new StatementRefusedError('53300', null, null); } });
  const refused = await save(job.folder, refusing);
  assert.ok(refused.status === 'refused');
  assert.deepEqual([refused.refusal.code, refused.earlierSave], ['database_refused', { status: 'not_known' }]);

  await rm(join(job.folder, 'deck.json'));
  const broken = await save(job.folder);
  assert.ok(broken.status === 'refused');
  assert.deepEqual([broken.refusal.code, broken.earlierSave], ['file_missing', { status: 'found', versionNumber: 2 }]);
});

test('the request is noted before it is sent', async () => {
  await changePlan(job.folder, 'Second');
  let pendingAtWrite: unknown;
  const { write } = job.services.database;
  const watching = withDatabase(job.services, {
    write: async (work) => {
      const found = await readProjectLink(job.folder);
      pendingAtWrite = found.status === 'linked' ? found.link.pending?.kind : found.status;
      return write(work);
    },
  });
  assert.equal(await savedNumber(job.folder, watching), 2);
  assert.equal(pendingAtWrite, 'version');
});
