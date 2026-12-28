// A database that was in use before a later migration came.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { migrate, readMigrations, schemaState } from '../src/db/migrate.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { getOriginal } from '../src/projects/get-original.ts';
import { keepPaidClips } from '../src/projects/keep-paid-clips.ts';
import { openProject } from '../src/projects/open-project.ts';
import { recordVoiceTrack } from '../src/projects/record-voice-track.ts';
import { insertProject } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion, writeOriginal } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { sampleVoice } from '../src/testing/sample-voice.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));

let testDatabase: TestDatabase;
let sample: SampleProject;

before(async () => {
  testDatabase = await createTestDatabase();
  sample = await createSampleProject(testDatabase.database);
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});

test('projects from before the voice tables stay as they were, and can be given a voice', async () => {
  const { database } = testDatabase;
  const { services } = sample;
  const migrations = await readMigrations(MIGRATIONS_FOLDER);
  // A project of each age: one from 0001 alone, one with an original, which 0002 brought.
  await migrate(database, migrations.slice(0, 1), services.clock);
  const oldest = await insertProject(database);
  await migrate(database, migrations.slice(0, 2), services.clock);
  const { original, source } = await writeOriginal(sample.folder, 'review.pptx');
  const prepared = sampleVersion(sample.picture, { deck: { source } });
  const created = await createProject(services, LOCAL_PRINCIPAL, { name: 'Review', prepared, original });
  assert.ok(created.status === 'committed');
  const { projectId, versionId } = created.value;

  assert.deepEqual(await migrate(database, migrations, services.clock), { applied: migrations.slice(2).map((migration) => migration.name) });
  assert.deepEqual(await schemaState(database, migrations), { status: 'current' });

  const upgraded = await openProject(services, LOCAL_PRINCIPAL, { projectId });
  assert.ok(upgraded.status === 'opened');
  const { deckText, planText, hasOriginal, voice, files } = upgraded.project;
  assert.deepEqual([deckText, planText, hasOriginal, voice, files.length], [prepared.deckText, prepared.planText, true, null, 1]);
  const download = await getOriginal(services, LOCAL_PRINCIPAL, { projectId, destinationPath: `${sample.folder}/${randomUUID()}` });
  assert.equal(download.status, 'copied');

  const ann = await sampleVoice(sample.folder, 'Ann');
  const opened = await openProject(services, LOCAL_PRINCIPAL, { projectId: oldest });
  assert.ok(opened.status === 'opened' && opened.project.voice === null);
  for (const place of [{ projectId, versionId }, { projectId: oldest, versionId: opened.project.version.versionId }]) {
    const outcome = await recordVoiceTrack(services, LOCAL_PRINCIPAL, { ...place, prepared: ann, replaces: null });
    assert.ok(outcome.status === 'committed' && outcome.value.number === 1, JSON.stringify(outcome));
    const kept = await keepPaidClips(services, LOCAL_PRINCIPAL, { projectId: place.projectId, files: ann.files });
    assert.ok(kept.status === 'committed' && kept.value.added === 2, JSON.stringify(kept));
    const withVoice = await openProject(services, LOCAL_PRINCIPAL, { projectId: place.projectId });
    assert.ok(withVoice.status === 'opened');
    assert.equal(withVoice.project.voice?.voiceText, ann.voiceText);
  }
});
