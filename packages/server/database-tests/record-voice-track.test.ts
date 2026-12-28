import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { MutationOutcome } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import type { Principal } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import type { PreparedVoice } from '../src/projects/prepare-voice.ts';
import { storedObject } from '../src/projects/project-services.ts';
import { recordVoiceTrack } from '../src/projects/record-voice-track.ts';
import type { VoiceTrackRef } from '../src/projects/record-voice-track.ts';
import { saveVersion } from '../src/projects/save-version.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { countRows } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { sampleVoice } from '../src/testing/sample-voice.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const STRANGER: Principal = { ...LOCAL_PRINCIPAL, workspaceId: randomUUID() };

let testDatabase: TestDatabase;
let sample: SampleProject;
let version: VersionRef;
let ann: PreparedVoice;
let bob: PreparedVoice;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
  [ann, bob] = [await sampleVoice(sample.folder, 'Ann'), await sampleVoice(sample.folder, 'Bob')];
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

function record(prepared: PreparedVoice, replaces: string | null, changes: { from?: Partial<VersionRef>; principal?: Principal; mutationId?: string } = {}) {
  const { projectId, versionId } = { ...version, ...changes.from };
  return recordVoiceTrack(sample.services, changes.principal ?? LOCAL_PRINCIPAL, { projectId, versionId, prepared, replaces, mutationId: changes.mutationId });
}

function saved(outcome: MutationOutcome<VoiceTrackRef>): VoiceTrackRef {
  assert.ok(outcome.status === 'committed' && !outcome.replayed, JSON.stringify(outcome));
  const { number, id } = outcome.value;
  return { number, id };
}

const refusalCode = (outcome: MutationOutcome<unknown>) => (outcome.status === 'refused' ? outcome.refusal.code : outcome.status);
const rows = () => countRows(testDatabase.database, ['voice_tracks', 'voice_files', 'objects', 'mutation_receipts', 'project_versions']);

test('the same request twice records one track, also after a newer one', async () => {
  const first = saved(await record(ann, null));
  assert.equal(first.number, 1);
  const before = await rows();
  assert.deepEqual(await record(ann, null), { status: 'committed', value: { ...first, storedAgain: [] }, replayed: true });
  assert.deepEqual(await rows(), before);
  assert.equal(saved(await record(bob, first.id)).number, 2);
  assert.deepEqual(await record(ann, null), { status: 'committed', value: { ...first, storedAgain: [] }, replayed: true });
});

test('a repeated request stores the sound again whose stored file is missing', async () => {
  await record(ann, null);
  const [sound] = ann.files;
  const object = storedObject(LOCAL_PRINCIPAL, sound);
  await rm(join(sample.folder, 'store', object.key));
  const repeated = await record(ann, null);
  assert.ok(repeated.status === 'committed' && repeated.replayed);
  assert.deepEqual(repeated.value.storedAgain, [sound.path]);
  assert.ok(await sample.services.objects.has(object));
});

test('word times that changed under the same voice.json are another request', async () => {
  await record(ann, null, { mutationId: 'same-id' });
  const withoutTimes = { ...ann, files: ann.files.slice(0, 1), leftOut: [ann.files[1].path] };
  assert.equal(refusalCode(await record(withoutTimes, null, { mutationId: 'same-id' })), 'mutation_reused');
  assert.equal(refusalCode(await record(withoutTimes, null)), 'stale_voice');
});

test("a colleague's newer track is not hidden, and nothing of the refused one is stored", async () => {
  const newest = saved(await record(ann, null));
  const cat = await sampleVoice(sample.folder, 'Cat');
  const before = await rows();
  const message = 'The voice was not saved: the project has a newer voice track than your folder.';
  assert.deepEqual(await record(cat, null), { status: 'refused', refusal: { code: 'stale_voice', message, newestVoice: newest } });
  assert.deepEqual(await rows(), before);
  assert.equal(await sample.services.objects.has(storedObject(LOCAL_PRINCIPAL, cat.files[0])), false);
});

test('a track that the project does not have cannot be replaced, also when its number is the same', async () => {
  const message = 'The voice was not saved: your folder started from a voice track that this project does not have.';
  const lost = saved(await record(ann, null));
  for (const replaces of [randomUUID(), 'not-an-id']) {
    assert.deepEqual(await record(bob, replaces), { status: 'refused', refusal: { code: 'stale_voice', message, newestVoice: lost } });
  }
  // An older backup is restored, and a colleague records another track 1.
  await testDatabase.database.write(async (sql) => {
    await sql.query('DELETE FROM voice_files WHERE project_id = $1', [version.projectId]);
    await sql.query('DELETE FROM voice_tracks WHERE project_id = $1', [version.projectId]);
  });
  const colleagues = saved(await record(await sampleVoice(sample.folder, 'Cat'), null));
  assert.equal(colleagues.number, lost.number);
  assert.deepEqual(await record(bob, lost.id), { status: 'refused', refusal: { code: 'stale_voice', message, newestVoice: colleagues } });
});

test('a voice can be recorded for an earlier version, and makes no version itself', async () => {
  const prepared = sampleVersion(sample.picture, { plan: { outline: 'Changed' } });
  const changed = await saveVersion(sample.services, LOCAL_PRINCIPAL, { projectId: version.projectId, expectedVersionId: version.versionId, prepared });
  assert.ok(changed.status === 'committed');
  const first = saved(await record(ann, null));
  assert.equal(saved(await record(bob, first.id, { from: changed.value })).number, 2);
  const tracks = await testDatabase.database.readSnapshot((sql) => sql.query(
    'SELECT version_number AS version FROM voice_tracks WHERE project_id = $1 ORDER BY number', [version.projectId]));
  assert.deepEqual(tracks, [{ version: 1 }, { version: 2 }]);
});

test("an unknown version is refused, and another workspace's project looks like an unknown one", async () => {
  const { id } = saved(await record(ann, null));
  const before = await rows();
  for (const versionId of [randomUUID(), 'not-an-id']) {
    assert.equal(refusalCode(await record(bob, id, { from: { versionId } })), 'version_not_found');
  }
  const unknown = await record(bob, id, { from: { projectId: randomUUID() } });
  assert.equal(refusalCode(unknown), 'project_not_found');
  assert.deepEqual(await record(bob, id, { from: { projectId: 'not-an-id' } }), unknown);
  assert.deepEqual(await record(bob, id, { principal: STRANGER }), unknown);
  assert.equal(await sample.services.objects.has(storedObject(STRANGER, bob.files[0])), false);
  assert.deepEqual(await rows(), before);
});
