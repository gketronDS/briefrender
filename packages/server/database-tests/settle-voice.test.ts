import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { ConnectionLostError } from '../src/db/database.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { recordVoiceTrack, settleVoiceTrack, voiceRequest } from '../src/projects/record-voice-track.ts';
import type { VoiceToRecord } from '../src/projects/record-voice-track.ts';
import { settleSave } from '../src/projects/save-version.ts';
import { createSampleProject, sampleVersion } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { sampleVoice } from '../src/testing/sample-voice.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

let testDatabase: TestDatabase;
let sample: SampleProject;
let input: VoiceToRecord;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
  const created = await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared: sampleVersion(sample.picture), original: null });
  assert.ok(created.status === 'committed');
  input = { ...created.value, prepared: await sampleVoice(sample.folder, 'Ann'), replaces: null };
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});

test('a voice is found by the id that was noted before it was sent, and only as a voice', async () => {
  const noted = { projectId: input.projectId, mutationId: voiceRequest(LOCAL_PRINCIPAL, input).mutationId };
  assert.deepEqual(await settleVoiceTrack(sample.services, LOCAL_PRINCIPAL, noted), { status: 'not_saved' });
  const recorded = await recordVoiceTrack(sample.services, LOCAL_PRINCIPAL, input);
  assert.ok(recorded.status === 'committed');
  const { number, id } = recorded.value;
  assert.deepEqual(await settleVoiceTrack(sample.services, LOCAL_PRINCIPAL, noted), { status: 'saved', track: { number, id } });
  assert.deepEqual(await settleSave(sample.services, LOCAL_PRINCIPAL, noted), { status: 'not_saved' });
  // The id does not depend on how the caller writes the ids it is made from.
  const inCapitals = { ...input, projectId: input.projectId.toUpperCase(), versionId: input.versionId.toUpperCase() };
  assert.equal(voiceRequest(LOCAL_PRINCIPAL, inCapitals).mutationId, noted.mutationId);

  const silent = { ...sample.services.database, write: async () => { throw new ConnectionLostError('lost', true); } };
  assert.deepEqual(await settleVoiceTrack({ ...sample.services, database: silent }, LOCAL_PRINCIPAL, noted), { status: 'unavailable' });
  const unknown = await settleVoiceTrack(sample.services, LOCAL_PRINCIPAL, { ...noted, projectId: randomUUID() });
  assert.equal(unknown.status, 'refused');
});
