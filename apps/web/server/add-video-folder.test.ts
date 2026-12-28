// A new video in the videos folder: its name, and that a failure leaves nothing.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { folderNameFor, UNFINISHED_PREFIX } from './add-video-folder.ts';
import { createFolderProjects } from './folder-projects.ts';
import { ProjectStoreProblem } from './project-store.ts';
import { LOCAL_PRINCIPAL } from './web-app.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-add-video-'));
after(() => rm(scratch, { recursive: true, force: true }));

async function emptyFolder(): Promise<string> {
  return mkdtemp(join(scratch, 'videos-'));
}

test('a title becomes one ordinary folder name', () => {
  const names = {
    'Checkout team: week of 9 March': 'Checkout team - week of 9 March',
    '../../etc/passwd': 'etc - passwd',
    '/absolute': 'absolute',
    'C:\\Users\\x': 'C - Users - x',
    '..': 'Video',
    ' \u0000\u202e\u200b ': 'Video',
    '.hidden': 'hidden',
    'a\nb\u001b[31m': 'a b [31m',
    'Who? <me> * "now".': 'Who me now',
    '日本語 é': '日本語 é',
  };
  for (const [title, name] of Object.entries(names)) {
    assert.equal(folderNameFor(title), name, JSON.stringify(title));
  }
  assert.ok(Buffer.byteLength(folderNameFor('🎬'.repeat(500))) <= 200);
});

test('a video that was made is listed and opens; a taken name gets a number', async () => {
  const root = await emptyFolder();
  const store = await createFolderProjects(root);
  await writeFile(join(root, 'Mine 2'), 'a file in the way');
  await symlink('/nowhere', join(root, 'Mine 3'));
  await mkdir(join(root, 'Mine 4'));
  const made = [];
  for (let count = 0; count < 2; count += 1) {
    made.push(await store.create(LOCAL_PRINCIPAL, { title: 'Mine' }, writeMarkerJob));
  }
  assert.deepEqual(made.map(({ title }) => title), ['Mine', 'Mine 5']);
  assert.deepEqual(await store.open(LOCAL_PRINCIPAL, made[1]?.id ?? ''), { folder: join(root, 'Mine 5'), title: 'Mine 5', state: 'video' });
  assert.deepEqual(await readdir(join(root, 'Mine 4')), []);
  assert.deepEqual((await readdir(root)).sort(), ['Mine', 'Mine 2', 'Mine 3', 'Mine 4', 'Mine 5']);
});

test('two videos of one name at the same moment get a folder each', async () => {
  const store = await createFolderProjects(await emptyFolder());
  const made = await Promise.all([1, 2, 3].map(() => store.create(LOCAL_PRINCIPAL, { title: 'Same' }, writeMarkerJob)));
  assert.deepEqual(made.map(({ title }) => title).sort(), ['Same', 'Same 2', 'Same 3']);
});

test('no name leads out of the videos folder', async () => {
  const outer = await emptyFolder();
  const root = join(outer, 'videos');
  await mkdir(root);
  const store = await createFolderProjects(root);
  for (const title of ['../out', '/tmp/out', '..', '.', 'a/../../out', '..\\out', '\u0000']) {
    await store.create(LOCAL_PRINCIPAL, { title }, writeMarkerJob);
  }
  assert.deepEqual(await readdir(outer), ['videos']);
  assert.equal((await store.list(LOCAL_PRINCIPAL)).length, 7);
});

test('a video is not listed while it is made, and a failure leaves nothing', async () => {
  const root = await emptyFolder();
  const store = await createFolderProjects(root);
  const failure = new Error('no luck');
  const making = store.create(LOCAL_PRINCIPAL, { title: 'Half' }, async (folder) => {
    await writeMarkerJob(folder);
    assert.deepEqual(await store.list(LOCAL_PRINCIPAL), []);
    throw failure;
  });
  await assert.rejects(making, failure);
  assert.deepEqual(await readdir(root), []);

  // What a crash leaves.
  await writeMarkerJob(join(root, `${UNFINISHED_PREFIX}left`));
  assert.deepEqual(await store.list(LOCAL_PRINCIPAL), []);
});

test('the default folder is made when it is missing; a named one is not', async () => {
  const outer = await emptyFolder();
  const root = join(outer, 'briefrender-videos');
  const patient = await createFolderProjects(root, { mayBeMissing: true });
  await patient.create(LOCAL_PRINCIPAL, { title: 'First' }, writeMarkerJob);
  assert.deepEqual(await readdir(root), ['First']);

  const strict = await createFolderProjects(root);
  await rm(root, { recursive: true });
  await assert.rejects(strict.create(LOCAL_PRINCIPAL, { title: 'First' }, writeMarkerJob), ProjectStoreProblem);
  assert.deepEqual(await readdir(outer), []);
});
