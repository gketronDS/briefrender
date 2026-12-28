import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { MARKER_PICTURE_4X3, MARKER_PICTURE_16X9, writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { prepareFolder, readJobFolder, readLocalFile } from './project-folder.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-project-folder-'));
after(() => rm(scratch, { recursive: true, force: true }));

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(scratch, 'job-'));
  await writeMarkerJob(folder);
});

const pathIn = (name: string) => join(folder, name);

test('the documents come as they are written, with each picture once', async () => {
  const job = await readJobFolder(folder);
  assert.ok(job.status === 'read');
  assert.deepEqual(job.deckJson, JSON.parse(await readFile(pathIn('deck.json'), 'utf8')));
  assert.deepEqual(job.planJson, JSON.parse(await readFile(pathIn('plan.json'), 'utf8')));
  assert.deepEqual(job.files.map((file) => [file.path, file.mediaType]), [[MARKER_PICTURE_16X9, 'image/png'], [MARKER_PICTURE_4X3, 'image/png']]);
  assert.equal(job.files[0]?.sizeBytes, (await readFile(pathIn(MARKER_PICTURE_16X9))).length);
  assert.equal((await prepareFolder(folder)).status, 'ready');
});

test('another kind of file is recognised by its own rule, from the first bytes that it asks for', async () => {
  const mediaTypeOf = (bytes: Uint8Array, sizeBytes: number) => `${Buffer.from(bytes).toString()} of ${sizeBytes}`;
  await writeFile(pathIn('sound'), 'ID3 and more');
  const file = await readLocalFile(pathIn('sound'), 'voice/a.mp3', { firstBytes: 3, mediaTypeOf });
  assert.ok(!('status' in file));
  assert.deepEqual([file.path, file.mediaType, file.sizeBytes], ['voice/a.mp3', 'ID3 of 12', 12]);
});

test('a folder without a plan can be read', async () => {
  await rm(pathIn('plan.json'));
  const job = await readJobFolder(folder);
  assert.ok(job.status === 'read');
  assert.equal(job.planJson, null);
});

async function refusalOf(): Promise<{ code: string; message: string }> {
  const result = await prepareFolder(folder);
  assert.ok(result.status === 'refused');
  const { code, message } = result.refusal;
  return { code, message: message.replaceAll(folder, 'JOB') };
}

test('a link that leaves the folder is not read', async () => {
  await rm(pathIn(MARKER_PICTURE_4X3));
  await writeFile(join(scratch, 'secret'), 'secret');
  await symlink(join(scratch, 'secret'), pathIn(MARKER_PICTURE_4X3));
  const message = `The file "${MARKER_PICTURE_4X3}" is a link that leads outside the job folder, so it is not read.`;
  assert.deepEqual(await refusalOf(), { code: 'unsafe_file_path', message });
});

test('a picture that is missing, changed or a web page is refused', async () => {
  await writeFile(pathIn(MARKER_PICTURE_4X3), '<html>');
  const job = await readJobFolder(folder);
  assert.ok(job.status === 'read');
  assert.equal(job.files[1]?.mediaType, 'application/octet-stream');
  assert.equal((await refusalOf()).code, 'file_changed');
  await rm(pathIn(MARKER_PICTURE_4X3));
  assert.equal((await refusalOf()).code, 'file_missing');
});

test('a deck or plan that cannot be read is one sentence', async () => {
  await writeFile(pathIn('plan.json'), '{');
  assert.deepEqual(await refusalOf(), { code: 'file_invalid', message: 'Cannot read plan: JOB/plan.json is not a video plan (not valid JSON)' });
  await rm(pathIn('deck.json'));
  assert.deepEqual(await refusalOf(), { code: 'file_missing', message: 'Cannot read deck: JOB/deck.json (ENOENT)' });
});
