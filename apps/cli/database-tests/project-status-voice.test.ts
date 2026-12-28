import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { useSavedJob } from '../src/testing/project-fixture.ts';
import { changePlan, changeVoice } from '../src/testing/project-jobs.ts';
import { runProject } from '../src/testing/run-project.ts';

const job = useSavedJob();
const save = () => runProject(job, ['save', job.folder]);

// Without the last line, which is about the original.
async function status(): Promise<string> {
  const { exitCode, stdout, stderr } = await runProject(job, ['status', job.folder]);
  assert.deepEqual([exitCode, stderr], [0, '']);
  return stdout.replace(/The original PowerPoint .+\n$/, '').replace(/"job-?[^"]*"|"[0-9a-f-]{36}"|"ID"/, 'NAME');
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
  assert.ok(some.includes(named) && !some.includes('If BRIEFRENDER_OBJECTS_FOLDER'), some);
});
