import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { MutationOutcome } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import type { Principal } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import type { PreparedVoice } from '../src/projects/prepare-voice.ts';
import { storedObject } from '../src/projects/project-services.ts';
import { recordVoiceTrack } from '../src/projects/record-voice-track.ts';
import type { VoiceTrackRef } from '../src/projects/record-voice-track.ts';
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

function record(prepared: PreparedVoice, replacesNumber: number | null, changes: { from?: Partial<VersionRef>; principal?: Principal; mutationId?: string } = {}) {
  const { projectId, versionId } = { ...version, ...changes.from };
  return recordVoiceTrack(sample.services, changes.principal ?? LOCAL_PRINCIPAL, { projectId, versionId, prepared, replacesNumber, mutationId: changes.mutationId });
}

const committed = (number: number, replayed = false): MutationOutcome<VoiceTrackRef> => ({ status: 'committed', value: { number }, replayed });
const refusalCode = (outcome: MutationOutcome<unknown>) => (outcome.status === 'refused' ? outcome.refusal.code : outcome.status);
const rows = () => countRows(testDatabase.database, ['voice_tracks', 'voice_files', 'objects', 'mutation_receipts', 'project_versions']);

test('the same request twice records one track, also after a newer one', async () => {
  assert.deepEqual(await record(ann, null), committed(1));
  const before = await rows();
  assert.deepEqual(await record(ann, null), committed(1, true));
  assert.deepEqual(await rows(), before);
  assert.deepEqual(await record(bob, 1), committed(2));
  assert.deepEqual(await record(ann, null), committed(1, true));
});

test("an unknown version is refused, and another workspace's project looks like an unknown one", async () => {
  await record(ann, null);
  const before = await rows();
  for (const versionId of [randomUUID(), 'not-an-id']) {
    assert.equal(refusalCode(await record(bob, 1, { from: { versionId } })), 'version_not_found');
  }
  const unknown = await record(bob, 1, { from: { projectId: randomUUID() } });
  assert.equal(refusalCode(unknown), 'project_not_found');
  assert.deepEqual(await record(bob, 1, { from: { projectId: 'not-an-id' } }), unknown);
  assert.deepEqual(await record(bob, 1, { principal: STRANGER }), unknown);
  assert.equal(await sample.services.objects.has(storedObject(STRANGER, bob.files[0])), false);
  assert.deepEqual(await rows(), before);
});
