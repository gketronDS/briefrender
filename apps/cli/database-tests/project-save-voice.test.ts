import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import { findVoiceTracks } from '../../../packages/server/src/projects/find-voice-tracks.ts';
import { useSavedJob } from '../src/testing/project-fixture.ts';
import { changePlan, changeVoice } from '../src/testing/project-jobs.ts';
import { runProject } from '../src/testing/run-project.ts';

const job = useSavedJob();
const save = () => runProject(job, ['save', job.folder]);
const saved = () => findVoiceTracks(job.services, LOCAL_PRINCIPAL, { projectId: job.first.projectId, startedFrom: null });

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
