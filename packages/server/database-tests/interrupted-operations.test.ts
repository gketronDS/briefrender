// Each operation that changes a project, when the database goes silent or an upload fails.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { ConnectionLostError } from '../src/db/database.ts';
import type { Database } from '../src/db/database.ts';
import type { MutationOutcome } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { applyEdit } from '../src/projects/apply-edit.ts';
import type { EditPlan } from '../src/projects/apply-edit.ts';
import { createProject } from '../src/projects/create-project.ts';
import { keepOriginal } from '../src/projects/keep-original.ts';
import { keepPaidClips } from '../src/projects/keep-paid-clips.ts';
import type { OriginalFile } from '../src/projects/original-file.ts';
import type { PreparedVersion } from '../src/projects/prepare-version.ts';
import type { PreparedVoice } from '../src/projects/prepare-voice.ts';
import type { ProjectServices } from '../src/projects/project-services.ts';
import { recordVoiceTrack } from '../src/projects/record-voice-track.ts';
import { saveVersion } from '../src/projects/save-version.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { countRows } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion, writeLocalFile, writeOriginal } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { sampleVoice } from '../src/testing/sample-voice.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const raiseRevision: EditPlan = async (plan) => ({ status: 'edited', plan: { ...plan, revision: plan.revision + 1 } });

let testDatabase: TestDatabase;
let sample: SampleProject;
let version: VersionRef;
let original: OriginalFile;
let nextDeck: PreparedVersion;
let voice: PreparedVoice;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});
beforeEach(async () => {
  const written = await writeOriginal(sample.folder, `${randomUUID()}.pptx`);
  original = written.original;
  nextDeck = sampleVersion(await writeLocalFile(sample.folder, 'assets/next.png', randomUUID()));
  voice = await sampleVoice(sample.folder, randomUUID());
  const prepared = sampleVersion(sample.picture, { deck: { source: written.source } });
  const outcome = await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared, original: null });
  assert.ok(outcome.status === 'committed');
  version = outcome.value;
});

const from = () => ({ projectId: version.projectId, expectedVersionId: version.versionId });
const OPERATIONS: Record<string, (services: ProjectServices) => Promise<MutationOutcome<unknown>>> = {
  saveVersion: (services) => saveVersion(services, LOCAL_PRINCIPAL, { ...from(), prepared: nextDeck }),
  applyEdit: (services) => applyEdit(services, LOCAL_PRINCIPAL, raiseRevision, { ...from(), edits: {}, reassemble: false }),
  keepOriginal: (services) => keepOriginal(services, LOCAL_PRINCIPAL, { projectId: version.projectId, original }),
  recordVoiceTrack: (services) => recordVoiceTrack(services, LOCAL_PRINCIPAL, {
    projectId: version.projectId, versionId: version.versionId, prepared: voice, replaces: null }),
  keepPaidClips: (services) => keepPaidClips(services, LOCAL_PRINCIPAL, { projectId: version.projectId, files: voice.files }),
};
const rows = () => countRows(testDatabase.database, ['project_versions', 'project_originals', 'voice_tracks', 'voice_files', 'paid_clips', 'decks', 'objects', 'mutation_receipts']);
const withDatabase = (changes: Partial<Database>): ProjectServices => ({ ...sample.services, database: { ...testDatabase.database, ...changes } });

const savesThenGoesSilent: Database['write'] = async (work) => {
  await testDatabase.database.write(work);
  throw new ConnectionLostError('lost', true);
};
const unreachable = async () => { throw new ConnectionLostError('lost', false); };

for (const [name, run] of Object.entries(OPERATIONS)) {
  test(`${name}: a lost COMMIT is unknown, and the same request then finds what was saved`, async () => {
    const lost = await run(withDatabase({ write: savesThenGoesSilent }));
    assert.ok(lost.status === 'unknown' && lost.mutationId.startsWith(`${name}:`), JSON.stringify(lost));
    const before = await rows();
    const repeat = await run(sample.services);
    assert.ok(repeat.status === 'committed' && repeat.replayed);
    assert.deepEqual(await rows(), before);
  });

  test(`${name}: "unavailable" says nothing about an earlier attempt, which may have been saved`, async () => {
    assert.equal((await run(withDatabase({ write: savesThenGoesSilent }))).status, 'unknown');
    assert.deepEqual(await run(withDatabase({ write: unreachable, readSnapshot: unreachable })), { status: 'unavailable' });
    const later = await run(sample.services);
    assert.ok(later.status === 'committed' && later.replayed);
  });

  test(`${name}: a database that is never reached is unavailable, and nothing is uploaded`, async () => {
    const noUpload = { ...sample.services.objects, putFile: async () => { throw new Error('a file was uploaded'); } };
    const services = { ...withDatabase({ write: unreachable, readSnapshot: unreachable }), objects: noUpload };
    assert.deepEqual(await run(services), { status: 'unavailable' });
  });
}

for (const name of ['saveVersion', 'keepOriginal', 'recordVoiceTrack', 'keepPaidClips']) {
  test(`${name}: a failed upload leaves no row`, async () => {
    const before = await rows();
    const failing = { ...sample.services.objects, putFile: async () => { throw new Error('disk full'); } };
    await assert.rejects(OPERATIONS[name]({ ...sample.services, objects: failing }), /disk full/);
    assert.deepEqual(await rows(), before);
  });
}

test('a voice whose reply was lost once is not taken for a newer one of somebody else', async () => {
  let isFirst = true;
  const losesOneReply: Database['write'] = async (work) => {
    const result = await testDatabase.database.write(work);
    if (isFirst) {
      isFirst = false;
      throw new ConnectionLostError('lost', true);
    }
    return result;
  };
  const outcome = await OPERATIONS.recordVoiceTrack(withDatabase({ write: losesOneReply }));
  assert.ok(outcome.status === 'committed' && outcome.replayed, JSON.stringify(outcome));
});
