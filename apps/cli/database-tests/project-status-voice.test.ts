import assert from 'node:assert/strict';
import { appendFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import { findVoiceTracks } from '../../../packages/server/src/projects/find-voice-tracks.ts';
import type { OpenedFile } from '../../../packages/server/src/projects/open-project.ts';
import { writeLocalFile } from '../../../packages/server/src/testing/sample-project.ts';
import { voiceEntry, voiceJsonText } from '../../../packages/server/src/testing/sample-voice.ts';
import { openCopy, useSavedJob } from '../src/testing/project-fixture.ts';
import { changePlan, changeVoice, losingAnswers } from '../src/testing/project-jobs.ts';
import { runProject } from '../src/testing/run-project.ts';

const job = useSavedJob();
const save = () => runProject(job, ['save', job.folder]);

// Without the last line, which is about the original.
async function status(): Promise<string> {
  const { exitCode, stdout, stderr } = await runProject(job, ['status', job.folder]);
  assert.deepEqual([exitCode, stderr], [0, '']);
  return stdout.replace(/The original PowerPoint .+\n$/, '').replace(/"job-?[^"]*"|"[0-9a-f-]{36}"|"ID"/, 'NAME');
}

// A recording of the person, which is no paid clip.
async function ownVoice(folder: string): Promise<string> {
  return voiceJsonText([voiceEntry('s1', await writeLocalFile(folder, 'voice/s1.mp3', 'ID3 own', 'audio/mpeg'))]);
}

const VERSION_1 = 'version 1 of NAME (ID).';

test('a changed voice is not saved, although the deck and the plan are', async () => {
  await changeVoice(job.folder, 'Ann');
  assert.equal(await status(), `Not saved: the voice has changed since ${VERSION_1}\n`);
  await changePlan(job.folder, 'Second');
  assert.equal(await status(), `Not saved: plan.json and the voice have changed since ${VERSION_1}\n`);
  await save();
  assert.match(await status(), /^Saved: JOB is version 2 of NAME \(ID\)\.\n$/);
  await rm(join(job.folder, 'voice.json'));
  assert.match(await status(), /^Saved: .+\nvoice\.json is gone from your folder; the project still keeps it as voice track 1\.\n$/);
});

test('a paid clip that no voice.json names, and a voice that cannot be kept, are not saved', async () => {
  await writeFile(join(job.folder, 'paid-voice-s2.mp3'), 'ID3 paid');
  assert.equal(await status(), `Not saved: the paid voice clips have changed since ${VERSION_1}\n`);
  await save();
  assert.equal(await status(), `Saved: JOB is ${VERSION_1}\n`);
  await writeFile(join(job.folder, 'voice.json'), '{');
  assert.equal(await status(), `Not saved: the voice has changed since ${VERSION_1}\nThe voice cannot be kept as it is: voice.json is not valid JSON, so it cannot be saved.\nNot kept, so only in this folder: "voice.json"\n`);
});

test('missing sound is named, and can be stored again only from a folder that holds it', async () => {
  await changeVoice(job.folder, 'Ann');
  await save();
  await rm(join(job.scratch, 'store'), { recursive: true });
  const missing = '"assets/markers-16x9.png", "assets/markers-4x3.png", "voice/elevenlabs/s1-Ann.json", "voice/elevenlabs/s1-Ann.mp3"';
  const named = `Missing from the objects folder, so keep your folder: ${missing}\n`;
  const all = await status();
  assert.ok(all.startsWith('Saved, but not all of its files: ') && all.includes(`${named}If BRIEFRENDER_OBJECTS_FOLDER`), all);
  await rm(join(job.folder, 'voice/elevenlabs/s1-Ann.json'));
  const some = await status();
  const inFolder = missing.replace('"voice/elevenlabs/s1-Ann.json", ', '');
  assert.ok(some.includes(`Missing from the objects folder, so keep your folder: ${inFolder}\nIf BRIEFRENDER_OBJECTS_FOLDER names the right folder, this stores them again: `), some);
  assert.ok(some.includes('\nMissing from the objects folder, and saving your folder does not store them again: "voice/elevenlabs/s1-Ann.json"\n'), some);
});

test('a voice that was kept after all is named, also when the folder cannot be compared then', async () => {
  await changeVoice(job.folder, 'Ann');
  await runProject(job, ['save', job.folder], { wrapDatabase: (database) => losingAnswers({ ...job.services, database }).database });
  await rm(join(job.folder, 'deck.json'));
  const statusOfBroken = () => runProject(job, ['status', job.folder]);
  const { exitCode, stderr } = await statusOfBroken();
  assert.equal(exitCode, 1);
  assert.match(stderr, /^The voice of the earlier save was kept: it is track 1\.\nCannot read deck/);
  // It is settled now, and told only once.
  assert.match((await statusOfBroken()).stderr, /^Cannot read deck/);
});

const removeStored = (file: OpenedFile | undefined) => rm(join(job.scratch, 'store', file?.object.key ?? 'none'));
const SOUND_OF_ANN = 'voice/elevenlabs/s1-Ann.mp3';
const saved = () => findVoiceTracks(job.services, LOCAL_PRINCIPAL, { projectId: job.first.projectId, startedFrom: null });

test('a missing clip is named also when the voice has another file of that name, which is there', async () => {
  await changeVoice(job.folder, 'Ann');
  await save();
  await appendFile(join(job.folder, SOUND_OF_ANN), ' edited');
  await save();
  await removeStored((await saved()).paidClips.find(({ path }) => path === SOUND_OF_ANN));
  assert.ok((await status()).includes(`\nMissing from the objects folder, so keep your folder: "${SOUND_OF_ANN}"\nIf BRIEFRENDER_OBJECTS_FOLDER`));
  assert.ok((await save()).stdout.includes(`and now stored again from your folder: "${SOUND_OF_ANN}"\n`));
  assert.doesNotMatch(await status(), /Missing/);
});

test('missing sound of a newer voice is named, although this folder never held it', async () => {
  const other = await openCopy(job);
  await writeFile(join(other, 'voice.json'), await ownVoice(other));
  await runProject(job, ['save', other]);
  await removeStored((await saved()).newest?.files[0]);
  const answer = await status();
  assert.ok(answer.includes('\nMissing from the objects folder, and saving your folder does not store them again: "voice/s1.mp3"\n'), answer);
  assert.doesNotMatch(answer, /keep your folder|this stores them again/);
});

test('the copy of an edited clip is called unkept when the stored file of that clip is gone', async () => {
  await changeVoice(job.folder, 'Ann');
  await save();
  await appendFile(join(job.folder, SOUND_OF_ANN), ' edited');
  await save();
  const copy = await openCopy(job);
  await removeStored((await saved()).paidClips.find(({ path }) => path === SOUND_OF_ANN));
  const { stdout } = await runProject(job, ['status', copy]);
  assert.ok(stdout.includes(`\nMissing from the objects folder, and saving your folder does not store them again: "${SOUND_OF_ANN}"\n`), stdout);
  assert.ok(stdout.includes('\nNot kept, so only in this folder: "voice/elevenlabs/newest/s1-Ann.mp3"\n'), stdout);
});
