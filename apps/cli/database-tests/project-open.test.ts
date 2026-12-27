import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { LOCAL_PRINCIPAL, ObjectStoreError } from '../../../packages/server/src/ports.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { createSampleProject } from '../../../packages/server/src/testing/sample-project.ts';
import type { SampleProject } from '../../../packages/server/src/testing/sample-project.ts';
import { createTestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import type { TestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import { MARKER_PICTURE_16X9, MARKER_PICTURE_4X3 } from '../../media-executor/src/testing/marker-job.ts';
import { createFromFolder } from '../src/project-create.ts';
import { readProjectLink } from '../src/project-link.ts';
import { openIntoFolder } from '../src/project-open.ts';
import { addOriginal } from '../src/project-original.ts';
import type { FolderRefusal } from '../src/project-refusal.ts';
import { unreachable, withDatabase, writePptxJob } from '../src/testing/project-jobs.ts';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));

let testDatabase: TestDatabase;
let sample: SampleProject;
let job: string;
let originalPath: string;
let projectId: string;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
  job = join(sample.folder, 'job');
  originalPath = await writePptxJob(job);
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

const open = (folder: string, services: ProjectServices = sample.services, versionNumber?: number) => (
  openIntoFolder(services, LOCAL_PRINCIPAL, { projectId, versionNumber, folder }));

async function refusalOf(folder: string, services?: ProjectServices, versionNumber?: number): Promise<FolderRefusal> {
  const result = await open(folder, services, versionNumber);
  assert.ok(result.status === 'refused', JSON.stringify(result));
  return result.refusal;
}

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

test('an empty folder is filled and keeps its permissions; one with files in it is untouched', async () => {
  const { folder } = await newPlace();
  await mkdir(folder);
  await chmod(folder, 0o700);
  assert.equal((await open(folder)).status, 'opened');
  assert.equal((await stat(folder)).mode & 0o777, 0o700);

  const { place, folder: full } = await newPlace();
  await mkdir(full);
  await writeFile(join(full, 'mine.txt'), 'mine');
  assert.deepEqual(await refusalOf(full), { code: 'folder_not_empty', message: `Cannot open into ${full}: it already holds files. Name a new folder.` });
  assert.deepEqual([await readdir(place), await readdir(full)], [['opened'], ['mine.txt']]);
});

test('a file, a link to nothing and a path through a file are named as what they are', async () => {
  const { place } = await newPlace();
  const file = join(place, 'mine.txt');
  await writeFile(file, 'mine');
  const link = join(place, 'link');
  await symlink(join(place, 'gone'), link);
  const messageOf = async (folder: string) => (await refusalOf(folder)).message;
  assert.equal(await messageOf(file), `Cannot open into ${file}: it is not a folder. Name a new folder.`);
  assert.equal(await messageOf(join(file, 'job')), `Cannot open into ${join(file, 'job')}: it, or a part of its path, is not a folder. Name a new folder.`);
  for (const spelling of [link, `${link}/`]) {
    assert.equal(await messageOf(spelling), `Cannot open into ${spelling}: it is a link that leads nowhere. Name a new folder.`);
  }
  assert.deepEqual((await readdir(place)).toSorted(), ['link', 'mine.txt']);
});

test('an ending signal leaves no half-filled folder', { timeout: 60_000 }, async (t) => {
  // Reading a pipe that nobody writes into never ends, so the program is caught while it copies.
  const store = join(sample.folder, 'store-of-pipes');
  const objects = join(store, 'workspaces', LOCAL_PRINCIPAL.workspaceId, 'objects');
  await mkdir(objects, { recursive: true });
  for (const name of [MARKER_PICTURE_16X9, MARKER_PICTURE_4X3]) {
    const sha256 = createHash('sha256').update(await readFile(join(job, name))).digest('hex');
    execFileSync('mkfifo', [join(objects, sha256)]);
  }
  const env = { PATH: process.env.PATH, BRIEFRENDER_DATABASE_URL: testDatabase.url, BRIEFRENDER_OBJECTS_FOLDER: store };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    const { place, folder } = await newPlace();
    const child = spawn(process.execPath, [MAIN, 'project', 'open', projectId, '--out', folder], { env, stdio: 'ignore' });
    t.after(() => child.kill('SIGKILL'));
    while ((await readdir(place)).length === 0) {
      assert.equal(child.exitCode, null);
      await wait(20);
    }
    const ended = once(child, 'exit');
    child.kill(signal);
    assert.deepEqual(await ended, [null, signal]);
    assert.deepEqual(await readdir(place), []);
  }
});

test('files that appear while it is being opened are not replaced', async () => {
  const { place, folder } = await newPlace();
  const writeMeanwhile: ProjectServices['objects']['getFile'] = async (object, path) => {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'mine.txt'), 'mine');
    return sample.services.objects.getFile(object, path);
  };
  const services = { ...sample.services, objects: { ...sample.services.objects, getFile: writeMeanwhile } };
  assert.equal((await refusalOf(folder, services)).code, 'folder_not_empty');
  assert.deepEqual([await readdir(place), await readdir(folder)], [['opened'], ['mine.txt']]);
});

test('a stored file that is damaged leaves no folder', async () => {
  const { place, folder } = await newPlace();
  const getFile = async () => { throw new ObjectStoreError('object_damaged', 'The stored file is damaged.'); };
  const refusal = await refusalOf(folder, { ...sample.services, objects: { ...sample.services.objects, getFile } });
  assert.equal(refusal.code, 'object_damaged');
  assert.match(refusal.message, /^Cannot open the project, because of "assets\/markers-.+": The stored file is damaged\.$/);
  assert.deepEqual(await readdir(place), []);
});

test('the original comes with it only when it is asked for, under its own name', async () => {
  const { place, folder } = await newPlace();
  const openWithOriginal = () => openIntoFolder(sample.services, LOCAL_PRINCIPAL, { projectId, folder, withOriginal: true });
  const notKept = await openWithOriginal();
  assert.ok(notKept.status === 'refused');
  assert.equal(notKept.refusal.code, 'original_not_found');
  assert.deepEqual(await readdir(place), []);

  await addOriginal(sample.services, LOCAL_PRINCIPAL, { folder: job, originalPath });
  const opened = await openWithOriginal();
  assert.ok(opened.status === 'opened', JSON.stringify(opened));
  assert.deepEqual([opened.originalName, opened.original], ['talk.pptx', 'kept']);
  assert.deepEqual(await readFile(join(folder, 'talk.pptx')), await readFile(originalPath));
  const getFile: ProjectServices['objects']['getFile'] = async (object, path) => {
    if (path.endsWith('.pptx')) throw new ObjectStoreError('object_damaged', 'The stored file is damaged.');
    return sample.services.objects.getFile(object, path);
  };
  const services = { ...sample.services, objects: { ...sample.services.objects, getFile } };
  const damaged = await openIntoFolder(services, LOCAL_PRINCIPAL, { projectId, folder: `${folder}-damaged`, withOriginal: true });
  assert.ok(damaged.status === 'refused');
  assert.match(damaged.refusal.message, /^Cannot open the project with its PowerPoint file: The stored file is damaged\. /);
  assert.deepEqual(await readdir(place), ['opened']);
  const without = await open(`${folder}-2`);
  assert.ok(without.status === 'opened');
  assert.equal(without.originalName, null);
  assert.deepEqual((await readdir(`${folder}-2`)).toSorted(), ['assets', 'deck.json', 'plan.json', 'project.json']);
});

test('a hostile path in the database is refused', async () => {
  const { place, folder } = await newPlace();
  const { readSnapshot } = sample.services.database;
  const hostile = withDatabase(sample.services, {
    readSnapshot: (work) => readSnapshot((sql) => work({
      query: async <Row>(text: string, values?: readonly unknown[]) => {
        const rows = await sql.query<Row>(text, values);
        return text.includes('FROM deck_files') ? rows.map((row) => ({ ...row, path: '../outside.png' })) : rows;
      },
    })),
  });
  assert.equal((await refusalOf(folder, hostile)).code, 'unsafe_file_path');
  assert.deepEqual(await readdir(place), []);
});

test('an unknown version and a silent database are refused', async () => {
  const { place, folder } = await newPlace();
  assert.equal((await refusalOf(folder, sample.services, 7)).code, 'version_not_found');
  assert.equal((await refusalOf(folder, unreachable(sample.services))).code, 'database_unavailable');
  assert.deepEqual(await readdir(place), []);
});
