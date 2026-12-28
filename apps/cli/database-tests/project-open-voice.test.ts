import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_PRINCIPAL, ObjectStoreError } from '../../../packages/server/src/ports.ts';
import { findVoiceTracks } from '../../../packages/server/src/projects/find-voice-tracks.ts';
import { voiceEntry, voiceJsonText } from '../../../packages/server/src/testing/sample-voice.ts';
import { readLocalFile } from '../src/project-folder.ts';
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

const CLIP = 'voice/elevenlabs/s1-Ann.mp3';
const COPY = 'voice/elevenlabs/newest/s1-Ann.mp3';

async function openNew(): Promise<{ folder: string; stdout: string }> {
  const folder = join(job.scratch, randomUUID());
  const { exitCode, stdout } = await runProject(job, ['open', job.first.projectId, '--out', folder]);
  assert.equal(exitCode, 0);
  return { folder, stdout };
}

// The project then keeps another file of the clip than the one that its voice uses.
async function editClipAfterVoice(): Promise<void> {
  await changeVoice(job.folder, 'Ann');
  await save();
  assert.doesNotMatch((await openNew()).stdout, /newest file/);
  await appendFile(join(job.folder, CLIP), ' edited');
  assert.match((await save()).stderr, /^The voice was not kept: The file "voice\/elevenlabs\/s1-Ann\.mp3" is not the one voice\.json describes/);
}

test('a clip that was edited after the voice was made lies beside the one of the voice, and open says so', async () => {
  await editClipAfterVoice();
  const { folder, stdout } = await openNew();
  assert.ok(stdout.includes(`\nThe voice does not use the newest file of these paid clips. The newest lies in a folder beside the one of the voice, where no command uses it: "${COPY}"\n`
    + 'To use it, move it one folder up in the place of the file there, run the voice command again, and then save this folder.\n'), stdout);
  const edited = await readFile(join(job.folder, CLIP));
  assert.deepEqual(await readFile(join(folder, COPY)), edited);
  assert.notDeepEqual(await readFile(join(folder, CLIP)), edited);

  const status = await runProject(job, ['status', folder]);
  assert.match(status.stdout, /^Saved: /);
  assert.doesNotMatch(status.stdout, /Not kept/);
  assert.match((await save(folder)).stdout, /^Nothing has changed since version 1/);
  assert.match((await openNew()).stdout, /The newest lies in a folder beside/);

  // What open says, with the voice.json that the voice command then writes.
  await rename(join(folder, COPY), join(folder, CLIP));
  const sound = await readLocalFile(join(folder, CLIP), CLIP);
  assert.ok('sha256' in sound);
  await writeFile(join(folder, 'voice.json'), voiceJsonText([voiceEntry('s1', sound)]));
  assert.match((await save(folder)).stdout, /\nThe voice is kept with the project as track 2\.\n/);
  const next = await openNew();
  assert.doesNotMatch(next.stdout, /newest file/);
  assert.deepEqual(await readFile(join(next.folder, CLIP)), edited);
});

test('a newest file that is gone from the objects folder is named, and does not stop the opening', async () => {
  await editClipAfterVoice();
  const { paidClips } = await findVoiceTracks(job.services, LOCAL_PRINCIPAL, { projectId: job.first.projectId, startedFrom: null });
  const newest = paidClips.find((clip) => clip.path === CLIP);
  await rm(join(job.scratch, 'store', newest?.object.key ?? 'none'));
  const { folder, stdout } = await openNew();
  assert.ok(stdout.includes(`\nThe voice does not use the newest file of these paid clips. The newest is missing from the objects folder or damaged there, so it is not in this folder: "${CLIP}"\n`), stdout);
  assert.deepEqual(await clipsIn(folder), CLIPS_OF_ANN);
});

test('a spare clip whose stored file is missing or damaged is named, and does not stop the opening', async () => {
  await changeVoice(job.folder, 'Ann');
  await save();
  await changeVoice(job.folder, 'Bob');
  await save();
  const { paidClips } = await findVoiceTracks(job.services, LOCAL_PRINCIPAL, { projectId: job.first.projectId, startedFrom: null });
  const storedFileOf = (path: string) => join(job.scratch, 'store', paidClips.find((clip) => clip.path === path)?.object.key ?? 'none');
  await rm(storedFileOf(CLIP));
  await writeFile(storedFileOf('voice/elevenlabs/s1-Ann.json'), 'damaged');
  const { folder, stdout } = await openNew();
  const lines = 'These paid voice clips are missing from the objects folder or damaged there, so they are not in this folder. The voice does not use them: '
    + `"voice/elevenlabs/s1-Ann.json", "${CLIP}"\n`;
  assert.ok(stdout.includes(`\n${lines}`), stdout);
  assert.doesNotMatch(stdout, /Files of other paid voice clips/);
  assert.deepEqual(await clipsIn(folder), ['s1-Bob.json', 's1-Bob.mp3']);
  assert.deepEqual(await readFile(join(folder, 'voice.json')), await readFile(join(job.folder, 'voice.json')));

  await rm(storedFileOf('voice/elevenlabs/s1-Bob.mp3'));
  const refused = await runProject(job, ['open', job.first.projectId, '--out', join(job.scratch, randomUUID())]);
  assert.equal(refused.exitCode, 1);
  assert.equal(refused.stderr, 'Cannot open the project, because of "voice/elevenlabs/s1-Bob.mp3": The stored file is missing.\n');
});
