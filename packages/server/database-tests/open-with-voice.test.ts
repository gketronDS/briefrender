import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { openProject } from '../src/projects/open-project.ts';
import type { OpenedVoice } from '../src/projects/open-project.ts';
import { prepareVoice } from '../src/projects/prepare-voice.ts';
import type { PreparedVoice } from '../src/projects/prepare-voice.ts';
import { recordVoiceTrack } from '../src/projects/record-voice-track.ts';
import type { VoiceTrackRef } from '../src/projects/record-voice-track.ts';
import { saveVersion } from '../src/projects/save-version.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { createSampleProject, sampleVersion, writeLocalFile } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { sampleVoice, voiceEntry, voiceJsonText } from '../src/testing/sample-voice.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

let testDatabase: TestDatabase;
let sample: SampleProject;
let version: VersionRef;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});
beforeEach(async () => {
  const outcome = await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared: sampleVersion(sample.picture), original: null });
  assert.ok(outcome.status === 'committed');
  version = outcome.value;
});

async function openVoice(versionNumber?: number): Promise<OpenedVoice | null> {
  const result = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId: version.projectId, versionNumber });
  assert.ok(result.status === 'opened', JSON.stringify(result));
  return result.project.voice;
}

// Replaces the newest track, whatever it is.
async function record(prepared: PreparedVoice): Promise<VoiceTrackRef> {
  const { projectId, versionId } = version;
  const replaces = (await openVoice())?.id ?? null;
  const outcome = await recordVoiceTrack(sample.services, LOCAL_PRINCIPAL, { projectId, versionId, prepared, replaces });
  assert.ok(outcome.status === 'committed' && !outcome.replayed, JSON.stringify(outcome));
  return outcome.value;
}

test('the voice comes back byte for byte, from wherever its files lay', async () => {
  const recording = await writeLocalFile(sample.folder, 'recordings/Ann é.WAV', 'a recording', 'audio/wav');
  const paid = await writeLocalFile(sample.folder, 'paid-voice-s2-0b.mp3', 'paid sound', 'audio/mpeg');
  const times = await writeLocalFile(sample.folder, 'paid-voice-s2-0b.json', '{"words": null}', 'application/json');
  const sceneThree = voiceEntry('s3', recording);
  const entries = [voiceEntry('s1', recording), voiceEntry('s2', paid, { timing_file: times.path }), sceneThree];
  const voiceText = `${voiceJsonText(entries).replaceAll('  ', '\t')}\n`;
  const files = [recording, paid, times];
  const result = prepareVoice({ voiceText, files });
  assert.ok(result.status === 'ready');
  const track = await record(result.prepared);

  const voice = await openVoice();
  assert.ok(voice !== null);
  assert.deepEqual([voice.id, voice.number, voice.voiceText], [track.id, 1, voiceText]);
  assert.deepEqual(voice.files.map((file) => file.path).sort(), files.map((file) => file.path).sort());
  for (const { path, object } of voice.files) {
    const source = files.find((file) => file.path === path);
    const destination = join(sample.folder, randomUUID());
    await sample.services.objects.getFile(object, destination);
    assert.equal(await readFile(destination, 'utf8'), await readFile(source?.sourcePath ?? '', 'utf8'), path);
    assert.deepEqual([object.mediaType, object.sizeBytes], [source?.mediaType, source?.sizeBytes]);
  }
});

test('Ann, then Bob, then Ann: opening gives Ann', async () => {
  const [ann, bob] = [await sampleVoice(sample.folder, 'Ann'), await sampleVoice(sample.folder, 'Bob')];
  assert.equal(await openVoice(), null);
  await record(ann);
  await record(bob);
  assert.deepEqual([(await openVoice())?.number, (await openVoice())?.voiceText], [2, bob.voiceText]);
  await record(ann);
  const voice = await openVoice();
  assert.deepEqual([voice?.number, voice?.voiceText], [3, ann.voiceText]);
  assert.deepEqual(voice?.files.map((file) => file.path), ann.files.map((file) => file.path).sort());
});

async function saveOtherWords(): Promise<VersionRef> {
  const scenes = [{ id: 's1', source_unit_id: 'u1', narration: { text: 'Other words.' }, duration: 4 }];
  const { projectId, versionId } = version;
  const saved = await saveVersion(sample.services, LOCAL_PRINCIPAL, {
    projectId, expectedVersionId: versionId, prepared: sampleVersion(sample.picture, { plan: { scenes } }) });
  assert.ok(saved.status === 'committed');
  return saved.value;
}

test('a version opens with the newest voice recorded for it or for an earlier one', async () => {
  const [ann, bob] = [await sampleVoice(sample.folder, 'Ann'), await sampleVoice(sample.folder, 'Bob')];
  const first = version;
  const second = await saveOtherWords();
  version = second;
  await record(ann);
  assert.equal(await openVoice(1), null, 'a version older than every voice has none');
  // Sound for the old words, recorded after the text changed.
  version = first;
  await record(bob);
  assert.equal((await openVoice(1))?.voiceText, bob.voiceText);
  // The newest version always opens with the newest voice.
  assert.equal((await openVoice(2))?.voiceText, bob.voiceText);
  version = second;
  await record(ann);
  assert.deepEqual([(await openVoice(1))?.number, (await openVoice(2))?.number, (await openVoice())?.number], [2, 3, 3]);
});

test('a voice made again for an old version does not hide the voice of the newest one', async () => {
  await record(await sampleVoice(sample.folder, 'Ann'));
  const first = version;
  const second = await saveOtherWords();
  version = second;
  await record(await sampleVoice(sample.folder, 'Bob'));
  const startedFrom = await openVoice(1);
  const { projectId, versionId } = first;
  const outcome = await recordVoiceTrack(sample.services, LOCAL_PRINCIPAL, {
    projectId, versionId, prepared: await sampleVoice(sample.folder, 'Cat'), replaces: startedFrom?.id ?? null });
  assert.ok(outcome.status === 'refused' && outcome.refusal.code === 'stale_voice', JSON.stringify(outcome));
  assert.equal((await openVoice())?.number, 2);
});
