import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_PRINCIPAL, ObjectStoreError } from '../../../packages/server/src/ports.ts';
import { findVoiceTracks } from '../../../packages/server/src/projects/find-voice-tracks.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { writeLocalFile } from '../../../packages/server/src/testing/sample-project.ts';
import { voiceEntry, voiceJsonText } from '../../../packages/server/src/testing/sample-voice.ts';
import { readProjectLink, writeProjectLink } from '../src/project-link.ts';
import type { ProjectLink } from '../src/project-link.ts';
import { keepVoice } from '../src/project-voice.ts';
import type { KeptTrack, KeptVoice } from '../src/project-voice.ts';
import { openCopy, useSavedJob } from '../src/testing/project-fixture.ts';
import { changeVoice, losingAnswers, unreachable } from '../src/testing/project-jobs.ts';
import { readFolderVoice } from '../src/voice-in-folder.ts';

const job = useSavedJob();

async function linkOf(folder: string): Promise<ProjectLink> {
  const found = await readProjectLink(folder);
  assert.ok(found.status === 'linked');
  return found.link;
}

async function keep(folder = job.folder, services: ProjectServices = job.services): Promise<KeptVoice> {
  return keepVoice(services, LOCAL_PRINCIPAL, { folder, link: await linkOf(folder), voice: await readFolderVoice(folder), stateBefore: null });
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
  assert.deepEqual(first.clips, { status: 'kept', added: 2, replaced: [], replacedOfTracks: [], older: [], storedAgain: [] });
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
  assert.deepEqual([(await keep()).clips, (await saved()).newest], [{ status: 'kept', added: 1, replaced: [], replacedOfTracks: [], older: [], storedAgain: [] }, null]);
});

test('a newer voice of somebody else is not hidden; both are named, and no file is changed', async () => {
  const other = await openCopy(job);
  await changeVoice(other, 'Bob');
  await keep(other);
  await changeVoice(job.folder, 'Ann');
  const before = await readFile(join(job.folder, 'project.json'), 'utf8');
  assert.deepEqual(refusalOf((await keep()).track), ['stale_voice', 'the project has a voice that your folder did not come from; its newest is track 1.']);
  assert.equal(await readFile(join(job.folder, 'project.json'), 'utf8'), before);

  const unknown = { ...(await linkOf(job.folder)), voiceTrackId: randomUUID() };
  await writeProjectLink(job.folder, unknown);
  assert.match(refusalOf((await keep()).track)[1] ?? '', /^your folder came from a voice track that this project does not have; its newest is track 1\.$/);
  // The same voice is no other voice, wherever it was saved.
  await changeVoice(job.folder, 'Bob');
  assert.equal((await keep()).track.status, 'unchanged');
  await changeVoice(job.folder, 'Ann');
  assert.equal(keptNumber(await keep()), 2);
  await changeVoice(other, 'Cat');
  assert.deepEqual(refusalOf((await keep(other)).track), ['stale_voice', 'your folder came from voice track 1 of the project, but its newest is track 2.']);
});

test('a silent database is no problem of a voice that the folder does not have', async () => {
  const { clips, track } = await keep(job.folder, unreachable(job.services));
  assert.deepEqual([clips.status, track.status], ['kept', 'unchanged']);
});

test('a lost answer stays noted, and a silent or full store is a refusal that notes nothing', async () => {
  await changeVoice(job.folder, 'Ann');
  const putFile = async () => { throw new ObjectStoreError('storage_failed', 'The file could not be copied (ENOSPC).'); };
  const full = await keep(job.folder, { ...job.services, objects: { ...job.services.objects, putFile } });
  assert.deepEqual([refusalOf(full.clips)[0], refusalOf(full.track)[0]], ['storage_failed', 'storage_failed']);
  const silent = await keep(job.folder, unreachable(job.services));
  assert.deepEqual([refusalOf(silent.clips)[0], refusalOf(silent.track)[0]], ['database_unavailable', 'database_unavailable']);
  assert.equal((await linkOf(job.folder)).pending, null);

  const lost = await keep(job.folder, losingAnswers(job.services));
  assert.deepEqual([lost.clips.status, lost.track.status], ['unknown', 'unknown']);
  assert.equal((await linkOf(job.folder)).pending?.kind, 'voice');
  assert.equal((await saved()).newest?.number, 1);
});

test('sound that is missing from the objects folder is stored again', async () => {
  await changeVoice(job.folder, 'Ann');
  await keep();
  await rm(join(job.scratch, 'store'), { recursive: true });
  const { clips, track } = await keep();
  const paths = ['voice/elevenlabs/s1-Ann.json', 'voice/elevenlabs/s1-Ann.mp3'];
  assert.deepEqual(clips, { status: 'kept', added: 0, replaced: [], replacedOfTracks: [], older: [], storedAgain: paths });
  assert.deepEqual(track.status === 'unchanged' && track.storedAgain, []);
});

test('a voice that was recorded before a newer one is sent again, and its missing sound is stored again', async () => {
  const fromBefore = await readFile(join(job.folder, 'project.json'), 'utf8');
  // A recording of the person, so that it is not stored again as a paid clip.
  const own = await writeLocalFile(job.folder, 'voice/s1.mp3', 'ID3 own', 'audio/mpeg');
  const ownVoice = voiceJsonText([voiceEntry('s1', own)]);
  await writeFile(join(job.folder, 'voice.json'), ownVoice);
  await keep();
  await changeVoice(job.folder, 'Bob');
  await keep();
  await writeFile(join(job.folder, 'voice.json'), ownVoice);
  await writeFile(join(job.folder, 'project.json'), fromBefore);
  await rm(join(job.scratch, 'store'), { recursive: true });
  const { track } = await keep();
  assert.deepEqual(track, { status: 'kept', number: 1, newerTrack: 2, storedAgain: ['voice/s1.mp3'], linkProblem: null });
});
