import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { findVoiceTracks } from '../src/projects/find-voice-tracks.ts';
import { keepPaidClips } from '../src/projects/keep-paid-clips.ts';
import type { PreparedVoice } from '../src/projects/prepare-voice.ts';
import { recordVoiceTrack } from '../src/projects/record-voice-track.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { createSampleProject, sampleVersion, writeLocalFile } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { sampleVoice } from '../src/testing/sample-voice.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const NONE = { startedFrom: null, newest: null, paidClips: [], everKept: [], filesOfTracks: [] };

let testDatabase: TestDatabase;
let sample: SampleProject;
let version: VersionRef;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
  const created = await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared: sampleVersion(sample.picture), original: null });
  assert.ok(created.status === 'committed');
  version = created.value;
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});

async function record(prepared: PreparedVoice, replaces: string | null): Promise<string> {
  const outcome = await recordVoiceTrack(sample.services, LOCAL_PRINCIPAL, { ...version, prepared, replaces });
  assert.ok(outcome.status === 'committed');
  return outcome.value.id;
}

const find = (startedFrom: string | null, projectId = version.projectId, principal = LOCAL_PRINCIPAL) => (
  findVoiceTracks(sample.services, principal, { projectId, startedFrom }));

test('a folder finds the track it started from and the newest one, each with its files', async () => {
  assert.deepEqual(await find(null), NONE);
  const [ann, bob] = [await sampleVoice(sample.folder, 'Ann'), await sampleVoice(sample.folder, 'Bob')];
  const first = await record(ann, null);
  const onlyOne = await find(first);
  assert.ok(onlyOne.newest !== null);
  assert.deepEqual(onlyOne.startedFrom, onlyOne.newest);

  const second = await record(bob, first);
  const { startedFrom, newest, filesOfTracks } = await find(first.toUpperCase());
  assert.deepEqual([startedFrom?.number, startedFrom?.voiceText], [1, ann.voiceText]);
  assert.deepEqual(startedFrom?.files.map((file) => file.path), ann.files.map((file) => file.path).sort());
  assert.deepEqual([newest?.id, newest?.number, newest?.voiceText], [second, 2, bob.voiceText]);
  const everyFile = [...ann.files, ...bob.files].map(({ path, sha256 }) => ({ path, sha256 }));
  assert.deepEqual(filesOfTracks, everyFile.sort((one, other) => (one.path < other.path ? -1 : 1)));
  for (const unknown of [null, randomUUID(), 'not-an-id']) {
    assert.deepEqual(await find(unknown), { startedFrom: null, newest, paidClips: [], everKept: [], filesOfTracks });
  }
  for (const projectId of [randomUUID(), 'not-an-id']) {
    assert.deepEqual(await find(first, projectId), NONE);
  }
  assert.deepEqual(await find(first, version.projectId, { ...LOCAL_PRINCIPAL, workspaceId: randomUUID() }), NONE);
});

test('the paid clips are found, also those that the newest track uses', async () => {
  const cat = await sampleVoice(sample.folder, 'Cat');
  const { newest } = await find(null);
  await record(cat, newest?.id ?? null);
  await keepPaidClips(sample.services, LOCAL_PRINCIPAL, { projectId: version.projectId, files: cat.files });
  const { paidClips } = await find(null);
  assert.deepEqual(paidClips.map(({ path, object }) => [path, object.sha256]), cat.files.map((file) => [file.path, file.sha256]).sort());
});

test('a clip that is not the newest of its path any more is still told', async () => {
  const path = 'paid-voice-s1.mp3';
  const hashes: string[] = [];
  for (const content of ['ID3 paid', 'ID3 edited']) {
    const clip = await writeLocalFile(sample.folder, path, content, 'audio/mpeg');
    await keepPaidClips(sample.services, LOCAL_PRINCIPAL, { projectId: version.projectId, files: [clip] });
    hashes.push(clip.sha256);
  }
  const { paidClips, everKept } = await find(null);
  assert.deepEqual(paidClips.filter((clip) => clip.path === path).map(({ object }) => object.sha256), hashes.slice(1));
  const kept = everKept.filter((clip) => clip.path === path).map((clip) => clip.sha256);
  assert.deepEqual(kept.sort(), hashes.sort());
});
