import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import { findVoiceTracks } from '../../../packages/server/src/projects/find-voice-tracks.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { readProjectLink } from '../src/project-link.ts';
import type { ProjectLink } from '../src/project-link.ts';
import { keepVoice } from '../src/project-voice.ts';
import type { KeptTrack, KeptVoice } from '../src/project-voice.ts';
import { useSavedJob } from '../src/testing/project-fixture.ts';
import { changeVoice } from '../src/testing/project-jobs.ts';
import { readFolderVoice } from '../src/voice-in-folder.ts';

const job = useSavedJob();

async function linkOf(folder: string): Promise<ProjectLink> {
  const found = await readProjectLink(folder);
  assert.ok(found.status === 'linked');
  return found.link;
}

async function keep(folder = job.folder, services: ProjectServices = job.services): Promise<KeptVoice> {
  return keepVoice(services, LOCAL_PRINCIPAL, { folder, link: await linkOf(folder), voice: await readFolderVoice(folder) });
}

function keptNumber({ track }: KeptVoice): number {
  assert.ok(track.status === 'kept', JSON.stringify(track));
  assert.equal(track.linkProblem, null);
  return track.number;
}

const saved = () => findVoiceTracks(job.services, LOCAL_PRINCIPAL, { projectId: job.first.projectId, startedFrom: null });
const refusalOf = (part: KeptTrack | KeptVoice['clips']) => (part.status === 'refused' ? [part.refusal.code, part.refusal.message] : [part.status]);

test('a voice is kept once with its clips, and the folder remembers its track', async () => {
  const nothing = await keep();
  assert.deepEqual([nothing.clips.status, nothing.track.status], ['kept', 'unchanged']);
  await changeVoice(job.folder, 'Ann');
  const first = await keep();
  assert.equal(keptNumber(first), 1);
  assert.deepEqual(first.clips, { status: 'kept', added: 2, storedAgain: [] });
  const { newest } = await saved();
  assert.equal(newest?.voiceText, await readFile(join(job.folder, 'voice.json'), 'utf8'));
  assert.deepEqual([(await linkOf(job.folder)).voiceTrackId, (await linkOf(job.folder)).pending], [newest?.id, null]);

  assert.equal((await keep()).track.status, 'unchanged');
  await changeVoice(job.folder, 'Bob');
  assert.equal(keptNumber(await keep()), 2);
  await changeVoice(job.folder, 'Ann');
  assert.equal(keptNumber(await keep()), 3);
});

test('paid clips are kept also beside a voice.json that cannot be, and beside none', async () => {
  await changeVoice(job.folder, 'Ann');
  await rm(join(job.folder, 'voice/elevenlabs/s1-Ann.mp3'));
  const broken = await keep();
  assert.deepEqual(refusalOf(broken.track), ['file_missing', 'The file "voice/elevenlabs/s1-Ann.mp3", which voice.json names, is missing.']);
  assert.deepEqual((await saved()).paidClips.map((clip) => clip.path), ['voice/elevenlabs/s1-Ann.json']);
  await writeFile(join(job.folder, 'paid-voice-s2.mp3'), 'ID3 paid');
  await rm(join(job.folder, 'voice.json'));
  assert.deepEqual([(await keep()).clips, (await saved()).newest], [{ status: 'kept', added: 1, storedAgain: [] }, null]);
});
