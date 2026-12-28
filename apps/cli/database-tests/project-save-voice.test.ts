import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, cp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { ConnectionLostError } from '../../../packages/server/src/db/database.ts';
import type { Database } from '../../../packages/server/src/db/database.ts';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import { findVoiceTracks } from '../../../packages/server/src/projects/find-voice-tracks.ts';
import { writeLocalFile } from '../../../packages/server/src/testing/sample-project.ts';
import { voiceEntry, voiceJsonText } from '../../../packages/server/src/testing/sample-voice.ts';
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

// Loses the connection once, at this call of the database, before anything is sent.
function losingCall(numberToLose: number): { options: ConnectOptions; wasLost: () => boolean } {
  let calls = 0;
  const loseOnce = () => {
    calls += 1;
    if (calls === numberToLose) throw new ConnectionLostError('lost', false);
  };
  const wrapDatabase = (database: Database): Database => ({
    ...database,
    write: async (work) => { loseOnce(); return database.write(work); },
    readSnapshot: async (work) => { loseOnce(); return database.readSnapshot(work); },
  });
  return { options: { wrapDatabase }, wasLost: () => calls >= numberToLose };
}

test('a voice that was just found to be saved is never called "not kept", wherever the connection is lost', async () => {
  await changeVoice(job.folder, 'Ann');
  await save();
  const saidOfVoice: string[] = [];
  for (let numberToLose = 1; ; numberToLose += 1) {
    await changePlan(job.folder, `Outline ${numberToLose}`);
    const { options, wasLost } = losingCall(numberToLose);
    const { exitCode, stderr } = await save(options);
    if (!wasLost()) break;
    assert.doesNotMatch(stderr, /not kept/, `call ${numberToLose}`);
    if (stderr.startsWith('The voice is the same')) {
      assert.equal(exitCode, 1);
      saidOfVoice.push(stderr);
    }
  }
  assert.deepEqual(saidOfVoice, ['The voice is the same as the one that is saved. Nothing was looked at again: lost\n']);
  assert.match((await save()).stdout, /^Nothing has changed since version \d+, /);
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

test('a voice that was kept before a newer one says so, and does not pass for the voice of the project', async () => {
  await changeVoice(job.folder, 'Ann');
  // Two copies with the same voice, which the project does not have yet.
  const copy = join(job.scratch, randomUUID());
  await cp(job.folder, copy, { recursive: true });
  await save();
  await changeVoice(job.folder, 'Bob');
  await save();
  const { exitCode, stdout, stderr } = await runProject(job, ['save', copy]);
  assert.equal(exitCode, 1);
  assert.match(stdout, /\nThe voice of your folder was kept before, as track 1\.\nThe project has a newer voice: track 2\.\n/);
  assert.match(stderr, /^No file of your voice was changed\. To go on with your voice, .+ project open ID --out <new folder>\n$/);
  assert.doesNotMatch(stdout + stderr, /is kept with the project|not kept:/);
  // The folder knows its track now, so nothing is sent again.
  assert.match((await runProject(job, ['save', copy])).stdout, /^Nothing has changed .+\nThe project has a newer voice: track 2\.\n/);
  assert.equal((await saved()).newest?.number, 2);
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
  assert.deepEqual(await saved(), { startedFrom: null, newest: null, paidClips: [], everKept: [], filesOfTracks: [] });
});

const CLIP_OF_ANN = 'voice/elevenlabs/s1-Ann.mp3';
const newestSizeOf = async (path: string) => (await saved()).paidClips.find((clip) => clip.path === path)?.object.sizeBytes;
const sizeInFolder = async (path: string) => (await readFile(join(job.folder, path))).length;

test('a folder that holds the older clip of its voice is saved, and does not make that clip the newest again', async () => {
  await changeVoice(job.folder, 'Ann');
  await save();
  const before = await openCopy(job);
  await appendFile(join(job.folder, CLIP_OF_ANN), ' edited');
  await save();
  const editedSize = await sizeInFolder(CLIP_OF_ANN);
  // The first was opened before the clip was edited, the second after it.
  for (const copy of [before, await openCopy(job)]) {
    assert.match((await runProject(job, ['status', copy])).stdout, /^Saved: /);
    assert.match((await runProject(job, ['save', copy])).stdout, /^Nothing has changed since version 1, /);
    assert.equal(await newestSizeOf(CLIP_OF_ANN), editedSize);
  }
});

test('a clip of an earlier voice does not hide the edited one after a voice with new words, and is named', async () => {
  await changeVoice(job.folder, 'Ann');
  await save();
  const editor = await openCopy(job);
  await appendFile(join(editor, CLIP_OF_ANN), ' edited');
  await runProject(job, ['save', editor]);
  const editedSize = await newestSizeOf(CLIP_OF_ANN);
  // As after new words: another clip is paid for, and the one of the old words stays in the folder.
  await changeVoice(job.folder, 'Bob');
  const named = `\nThe project has a newer file of these paid clips than your folder, and goes on giving that one: "${CLIP_OF_ANN}"\n`;
  assert.ok((await save()).stdout.includes(named));
  const status = await runProject(job, ['status', job.folder]);
  assert.match(status.stdout, /^Saved: /);
  assert.ok(status.stdout.includes(named), status.stdout);
  assert.match((await save()).stdout, /^Nothing has changed since version 1, /);
  assert.equal(await newestSizeOf(CLIP_OF_ANN), editedSize);
});

test('the way back that is given for a clip that a voice was made with puts that clip back', async () => {
  await changeVoice(job.folder, 'Ann');
  const paid = await readFile(join(job.folder, CLIP_OF_ANN));
  await save();
  // The voice command, after the clip was edited, writes a voice.json that names the edited clip.
  const editedVoice = async () => voiceJsonText([voiceEntry('s1', await writeLocalFile(job.folder, CLIP_OF_ANN, 'ID3 edited', 'audio/mpeg'))]);
  await writeFile(join(job.folder, 'voice.json'), await editedVoice());
  const { stdout } = await save();
  assert.match(stdout, / If the other one is right, put it in the place of the one in your folder, run the voice command again, and then save your folder\.\n/);
  await writeFile(join(job.folder, CLIP_OF_ANN), paid);
  await changeVoice(job.folder, 'Ann');
  await save();
  assert.deepEqual(await readFile(join(await openCopy(job), CLIP_OF_ANN)), paid);
});

test('the older clip of a voice is stored again when its stored file is missing, also beside a broken voice.json', async () => {
  await changeVoice(job.folder, 'Ann');
  await save();
  const copy = await openCopy(job);
  await appendFile(join(job.folder, CLIP_OF_ANN), ' edited');
  await save();
  await rm(join(job.scratch, 'store'), { recursive: true });
  await writeFile(join(copy, 'voice.json'), '{');
  assert.match((await runProject(job, ['save', copy])).stdout, /now stored again from your folder: .*"voice\/elevenlabs\/s1-Ann\.mp3"/);
});

test('an older copy of a clip that belongs to no voice does not replace the newest without saying so', async () => {
  const path = 'paid-voice-s2.mp3';
  await writeFile(join(job.folder, path), 'ID3 paid');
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
  assert.equal(await newestSizeOf(path), await sizeInFolder(path));
});
