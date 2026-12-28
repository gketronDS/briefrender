import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import type { LocalFile } from '../src/projects/deck-files.ts';
import { keepPaidClips } from '../src/projects/keep-paid-clips.ts';
import { openProject } from '../src/projects/open-project.ts';
import type { OpenedFile } from '../src/projects/open-project.ts';
import { prepareVoice } from '../src/projects/prepare-voice.ts';
import { recordVoiceTrack } from '../src/projects/record-voice-track.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { createSampleProject, sampleVersion, writeLocalFile } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { voiceEntry, voiceJsonText } from '../src/testing/sample-voice.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const PATH = 'voice/elevenlabs/s1-0a.mp3';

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

const sound = (path: string, content: string): Promise<LocalFile> => writeLocalFile(sample.folder, path, content, 'audio/mpeg');
const summary = (files: OpenedFile[]) => files.map(({ path, object }) => [path, object.sha256]);
const summaryOfLocal = (files: LocalFile[]) => files.map(({ path, sha256 }) => [path, sha256]);

async function keep(files: LocalFile[]): Promise<void> {
  const outcome = await keepPaidClips(sample.services, LOCAL_PRINCIPAL, { projectId: version.projectId, files });
  assert.equal(outcome.status, 'committed');
}

async function record(files: LocalFile[]): Promise<void> {
  const voice = prepareVoice({ voiceText: voiceJsonText(files.map((file, index) => voiceEntry(`s${index}`, file))), files });
  assert.ok(voice.status === 'ready', JSON.stringify(voice));
  const outcome = await recordVoiceTrack(sample.services, LOCAL_PRINCIPAL, { ...version, prepared: voice.prepared, replaces: null });
  assert.equal(outcome.status, 'committed');
}

async function open() {
  const result = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId: version.projectId, versionNumber: 1 });
  assert.ok(result.status === 'opened');
  return result.project;
}

test('a project without a voice opens with its paid clips, the newest of each path', async () => {
  const { paidClips, hiddenClips } = await open();
  assert.deepEqual([paidClips, hiddenClips], [[], []]);
  const other = await sound('paid-voice-s2-0b.mp3', 'other');
  await keep([await sound(PATH, 'paid'), other]);
  const edited = await sound(PATH, 'edited');
  await keep([edited]);
  const project = await open();
  assert.deepEqual([project.voice, summary(project.paidClips)], [null, summaryOfLocal([other, edited])]);
  assert.deepEqual(project.paidClips.map((file) => file.object.mediaType), ['audio/mpeg', 'audio/mpeg']);
});

test('where the voice of the version names the same file, the file of the voice is the only one', async () => {
  const paid = await sound(PATH, 'paid');
  const other = await sound('voice/elevenlabs/s2-0b.mp3', 'other');
  await keep([paid, other]);
  await record([paid]);
  assert.deepEqual((await open()).hiddenClips, []);
  const edited = await sound(PATH, 'edited later');
  await keep([edited]);
  const project = await open();
  assert.deepEqual(summary(project.voice?.files ?? []), summaryOfLocal([paid]));
  assert.deepEqual(summary(project.paidClips), summaryOfLocal([other]));
  assert.deepEqual(summary(project.hiddenClips), summaryOfLocal([edited]));
});

test('no paid clip stands in the way of a file of the voice, on any disk', async () => {
  const other = await sound('voice/elevenlabs/s3-0c.mp3', 'other');
  await keep([await sound('voice/elevenlabs/S1-0a.mp3', 'capital'), await sound('voice/elevenlabs/s2.mp3', 'a file'), other]);
  const elsewhere = await writeLocalFile(`${sample.folder}/other`, 'voice/elevenlabs/s2.mp3/own.mp3', 'in a folder', 'audio/mpeg');
  await record([await sound('voice/elevenlabs/s1-0a.mp3', 'small'), elsewhere]);
  const project = await open();
  assert.deepEqual(summary(project.paidClips), summaryOfLocal([other]));
  assert.deepEqual(project.hiddenClips.map((clip) => clip.path), ['voice/elevenlabs/S1-0a.mp3', 'voice/elevenlabs/s2.mp3']);
});
