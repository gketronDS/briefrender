import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { ConnectionLostError } from '../../../packages/server/src/db/database.ts';
import type { Database } from '../../../packages/server/src/db/database.ts';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import { findVoiceTracks } from '../../../packages/server/src/projects/find-voice-tracks.ts';
import type { ConnectOptions } from '../src/project-services.ts';
import { saveFolder } from '../src/project-save.ts';
import { openCopy, useSavedJob } from '../src/testing/project-fixture.ts';
import { changePlan, changeVoice, losingAnswers, unreachable } from '../src/testing/project-jobs.ts';
import { runProject } from '../src/testing/run-project.ts';

const job = useSavedJob();
const save = (options?: ConnectOptions) => runProject(job, ['save', job.folder], options);
const saved = () => findVoiceTracks(job.services, LOCAL_PRINCIPAL, { projectId: job.first.projectId, startedFrom: null });
const using = (change: (services: typeof job.services) => typeof job.services): ConnectOptions => (
  { wrapDatabase: (database) => change({ ...job.services, database }).database });

test('a changed voice is kept, with a new version or without one', async () => {
  await changePlan(job.folder, 'Second');
  await changeVoice(job.folder, 'Ann');
  const both = await save();
  assert.deepEqual([both.exitCode, both.stderr], [0, '']);
  assert.match(both.stdout, /^Saved as version 2\.\nPaid voice clips, now kept with the project: 2 files\.\nThe voice is kept with the project as track 1\.\n/);
  await changeVoice(job.folder, 'Bob');
  assert.match((await save()).stdout, /^The deck and the plan are the same as in version 2, so there is no new version\.\nPaid .+\nThe voice is kept with the project as track 2\.\n/);
  assert.match((await save()).stdout, /^Nothing has changed since version 2, so there is nothing to save\.\n/);
  assert.equal((await saved()).newest?.number, 2);
});

test('a voice that cannot be kept does not hide that the version is saved', async () => {
  await changePlan(job.folder, 'Second');
  await changeVoice(job.folder, 'Ann');
  await rm(join(job.folder, 'voice/elevenlabs/s1-Ann.mp3'));
  const { exitCode, stdout, stderr } = await save();
  assert.equal(exitCode, 1);
  assert.match(stdout, /^Saved as version 2\.\n/);
  assert.equal(stderr, 'The voice was not kept: The file "voice/elevenlabs/s1-Ann.mp3", which voice.json names, is missing.\n');
});

test('create says that the project is made, and by itself what became of the voice', async () => {
  await rm(join(job.folder, 'project.json'));
  await changeVoice(job.folder, 'Ann');
  await rm(join(job.folder, 'voice/elevenlabs/s1-Ann.mp3'));
  const { exitCode, stdout, stderr } = await runProject(job, ['create', job.folder, '--name', randomUUID()]);
  assert.equal(exitCode, 1);
  assert.match(stdout, /^Created project ID\. JOB is saved as its version 1\.\nPaid voice clips, now kept with the project: 1 file\.\n/);
  assert.match(stderr, /^The voice was not kept: The file .+ is missing\.\n$/);
});

test('a voice whose answer is lost is not known; a repeat finds it, and makes no second track', async () => {
  await changeVoice(job.folder, 'Ann');
  const lost = await save(using(losingAnswers));
  assert.equal(lost.exitCode, 1);
  assert.match(lost.stderr, /not known whether your paid voice clips were kept\..+\n.+not known whether the voice was kept\./);
  const silent = await save(using(unreachable));
  assert.match(silent.stderr, /^The database cannot be reached, so it is still not known whether the voice of the earlier save was kept\./);
  assert.doesNotMatch(lost.stderr + silent.stderr, /not kept|[Nn]ot saved/);

  const found = await save();
  assert.equal(found.exitCode, 0);
  assert.match(found.stdout, /^The deck and the plan are the same as in version 1, .+\nThe voice of the earlier save was kept: it is track 1\.\n/);
  assert.equal((await saved()).newest?.number, 1);
});

test('after a lost answer another voice is the next track, and other problems do not hide the earlier one', async () => {
  await changeVoice(job.folder, 'Ann');
  await save(using(losingAnswers));
  await changeVoice(job.folder, 'Bob');
  assert.match((await save()).stdout, /track 1\.\n.+\nThe voice is kept with the project as track 2\.\n/);

  await changeVoice(job.folder, 'Cat');
  await save(using(losingAnswers));
  await rm(join(job.folder, 'plan.json'));
  await rm(join(job.folder, 'deck.json'));
  const broken = await save();
  assert.match(broken.stderr, /^The voice of the earlier save was kept: it is track 3\.\nNothing was saved now: Cannot read deck/);
});

test('when only the voice loses its answer, the version is still called saved', async () => {
  await changePlan(job.folder, 'Second');
  await changeVoice(job.folder, 'Ann');
  let writes = 0;
  const losingAfterTheFirst = (database: Database): Database => ({ ...database, write: async (work) => {
    const value = await database.write(work);
    writes += 1;
    if (writes > 1) throw new ConnectionLostError('lost', true);
    return value;
  } });
  const { exitCode, stdout, stderr } = await save({ wrapDatabase: losingAfterTheFirst });
  assert.equal(exitCode, 1);
  assert.match(stdout, /^Saved as version 2\.\n/);
  assert.match(stderr, /not known whether the voice was kept\./);
  assert.match((await save()).stdout, /\nThe voice of the earlier save was kept: it is track 1\.\n/);
});

test("somebody else's newer voice is named beside the folder's own, with what to do", async () => {
  await changeVoice(job.folder, 'Ann');
  await save();
  const other = await openCopy(job);
  await changeVoice(other, 'Bob');
  await runProject(job, ['save', other]);
  assert.match((await save()).stdout, /^Nothing has changed .+\nThe project has a newer voice: track 2\.\n/);
  await changePlan(job.folder, 'Second');
  await changeVoice(job.folder, 'Cat');
  const voiceText = await readFile(join(job.folder, 'voice.json'), 'utf8');
  const { exitCode, stdout, stderr } = await save();
  assert.equal(exitCode, 1);
  assert.match(stdout, /^Saved as version 2\.\n/);
  assert.match(stderr, /^The voice was not kept: your folder came from voice track 1 of the project, but its newest is track 2\.\nNo file of your voice was changed\. .+ project open ID --out <new folder>\n$/);
  assert.equal(await readFile(join(job.folder, 'voice.json'), 'utf8'), voiceText);
});

test('sound that changes while it is being saved is refused, and nothing half old is kept', async () => {
  await changeVoice(job.folder, 'Ann');
  const { objects } = job.services;
  const putFile: typeof objects.putFile = async (object, path) => {
    await appendFile(path, ' and more');
    return objects.putFile(object, path);
  };
  const result = await saveFolder({ ...job.services, objects: { ...objects, putFile } }, LOCAL_PRINCIPAL, job.folder);
  assert.ok(result.status === 'unchanged' && result.voice.clips.status === 'refused' && result.voice.track.status === 'refused', JSON.stringify(result));
  assert.equal(result.voice.track.refusal.code, 'content_mismatch');
  assert.deepEqual(await saved(), { startedFrom: null, newest: null, paidClips: [], everKept: [] });
});

test('a copy from before a clip was edited does not put the earlier clip back without saying so', async () => {
  const path = 'voice/elevenlabs/s1-Ann.mp3';
  await changeVoice(job.folder, 'Ann');
  await save();
  const older = await openCopy(job);
  await appendFile(join(job.folder, path), ' edited');
  const line = `\nThe project had another file of these paid clips, and the one from your folder is now its newest: "${path}"\n`;
  assert.ok((await save()).stdout.includes(line));
  const saveOlder = () => runProject(job, ['save', older]);
  assert.ok((await saveOlder()).stdout.includes(line));
  assert.doesNotMatch((await saveOlder()).stdout, /another file/);
  // The way back that the line gives.
  await save();
  const newest = (await saved()).paidClips.find((clip) => clip.path === path);
  assert.equal(newest?.object.sizeBytes, (await readFile(join(job.folder, path))).length);
});
