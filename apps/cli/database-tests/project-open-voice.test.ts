import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_PRINCIPAL, ObjectStoreError } from '../../../packages/server/src/ports.ts';
import { openIntoFolder } from '../src/project-open.ts';
import { openCopy, useSavedJob } from '../src/testing/project-fixture.ts';
import { changePlan, changeVoice, withDatabase } from '../src/testing/project-jobs.ts';
import { runProject } from '../src/testing/run-project.ts';

const job = useSavedJob();
const save = (folder = job.folder) => runProject(job, ['save', folder]);
const CLIPS_OF_ANN = ['s1-Ann.json', 's1-Ann.mp3'];
const clipsIn = async (folder: string) => (await readdir(join(folder, 'voice/elevenlabs'))).sort();

test('a project opens with its voice and with every paid clip, and is then the same as what is saved', async () => {
  await changeVoice(job.folder, 'Ann');
  await save();
  await changeVoice(job.folder, 'Bob');
  await writeFile(join(job.folder, 'paid-voice-s2.mp3'), 'ID3 paid');
  await save();

  const copy = await openCopy(job);
  for (const name of ['voice.json', 'paid-voice-s2.mp3', 'voice/elevenlabs/s1-Ann.mp3', 'voice/elevenlabs/s1-Bob.json']) {
    assert.deepEqual(await readFile(join(copy, name)), await readFile(join(job.folder, name)), name);
  }
  assert.match((await save(copy)).stdout, /^Nothing has changed since version 1/);
  await changeVoice(copy, 'Cat');
  assert.match((await save(copy)).stdout, /\nThe voice is kept with the project as track 3\.\n/);
  const { stdout } = await runProject(job, ['open', job.first.projectId, '--out', join(job.scratch, randomUUID())]);
  assert.match(stdout, /^Opened version 1 .+\nIts voice is in it too: track 3\.\nFiles of other paid voice clips in it: 5\.\n/);
});

test('an old version opens with the voice it had, and paid clips come also without a voice', async () => {
  await changePlan(job.folder, 'Second');
  await changeVoice(job.folder, 'Ann');
  await save();
  const old = join(job.scratch, randomUUID());
  await runProject(job, ['open', job.first.projectId, '--out', old, '--version', '1']);
  await assert.rejects(readFile(join(old, 'voice.json')), { code: 'ENOENT' });
  assert.deepEqual(await clipsIn(old), CLIPS_OF_ANN);
  await changeVoice(old, 'Bob');
  assert.match((await save(old)).stderr, /^The voice was not kept: the project has a voice that your folder did not come from; its newest is track 1\./);
});

test('a hostile path of a voice or a clip, and missing sound, leave no folder', async () => {
  await changeVoice(job.folder, 'Ann');
  await save();
  const folder = join(job.scratch, randomUUID());
  const { readSnapshot } = job.services.database;
  for (const [table, path] of [['voice_files', 'plan.json'], ['voice_files', '../a.wav'], ['paid_clips', 'voice.json']]) {
    const hostile = withDatabase(job.services, { readSnapshot: (work) => readSnapshot((sql) => work({
      query: async <Row>(text: string, values?: readonly unknown[]) => {
        const rows = await sql.query<Row>(text, values);
        return text.includes(`FROM ${table}`) ? rows.map((row) => ({ ...row, path })) : rows;
      },
    })) });
    const result = await openIntoFolder(hostile, LOCAL_PRINCIPAL, { projectId: job.first.projectId, folder });
    assert.ok(result.status === 'refused', path);
    assert.equal(result.refusal.code, 'unsafe_file_path');
  }
  const { objects } = job.services;
  const getFile: typeof objects.getFile = async (object, path) => {
    if (path.includes('/voice/')) throw new ObjectStoreError('object_missing', 'The stored file is missing.');
    return objects.getFile(object, path);
  };
  const result = await openIntoFolder({ ...job.services, objects: { ...objects, getFile } }, LOCAL_PRINCIPAL, { projectId: job.first.projectId, folder });
  assert.ok(result.status === 'refused');
  assert.equal(result.refusal.message, 'Cannot open the project, because of "voice/elevenlabs/s1-Ann.json": The stored file is missing.');
  await assert.rejects(readdir(folder), { code: 'ENOENT' });
});

test('a clip that was edited after the voice was made is named by open, with what to do', async () => {
  const path = 'voice/elevenlabs/s1-Ann.mp3';
  await changeVoice(job.folder, 'Ann');
  await save();
  const open = () => runProject(job, ['open', job.first.projectId, '--out', join(job.scratch, randomUUID())]);
  assert.doesNotMatch((await open()).stdout, /newest file/);
  await appendFile(join(job.folder, path), ' edited');
  assert.match((await save()).stderr, /^The voice was not kept: The file "voice\/elevenlabs\/s1-Ann\.mp3" is not the one voice\.json describes/);
  const { exitCode, stdout } = await open();
  assert.equal(exitCode, 0);
  assert.ok(stdout.includes(`\nThe newest file of these paid clips is kept but is not in this folder, because the voice uses another one: "${path}"\n`
    + 'To use the newest file, run the voice command again in the folder it was saved from, and then save that folder.\n'), stdout);
});
