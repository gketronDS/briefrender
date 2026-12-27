// PostgreSQL reads a uuid in capitals as the same id. So must everything that compares ids as text.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { applyEdit } from '../src/projects/apply-edit.ts';
import type { EditPlan } from '../src/projects/apply-edit.ts';
import { createProject } from '../src/projects/create-project.ts';
import { getOriginal } from '../src/projects/get-original.ts';
import { keepOriginal } from '../src/projects/keep-original.ts';
import { listVersions } from '../src/projects/list-projects.ts';
import { openProject } from '../src/projects/open-project.ts';
import { saveVersion } from '../src/projects/save-version.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { createSampleProject, sampleVersion, writeOriginal } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const raiseRevision: EditPlan = async (plan) => ({ status: 'edited', plan: { ...plan, revision: plan.revision + 1 } });

let testDatabase: TestDatabase;
let sample: SampleProject;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});

const from = ({ projectId, versionId }: VersionRef) => ({ projectId, expectedVersionId: versionId });
const fromInCapitals = ({ projectId, versionId }: VersionRef) => ({ projectId: projectId.toUpperCase(), expectedVersionId: versionId.toUpperCase() });

test('an id in capitals is the same id, and its request the same request', async () => {
  const { services } = sample;
  const { original, source } = await writeOriginal(sample.folder, 'review.pptx');
  const prepared = (outline: string) => sampleVersion(sample.picture, { deck: { source }, plan: { outline } });
  const created = await createProject(services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared: prepared('One'), original: null });
  assert.ok(created.status === 'committed');

  const save = (ids: ReturnType<typeof from>) => saveVersion(services, LOCAL_PRINCIPAL, { ...ids, prepared: prepared('Two') });
  const saved = await save(fromInCapitals(created.value));
  assert.ok(saved.status === 'committed', JSON.stringify(saved));
  assert.equal(saved.value.projectId, created.value.projectId);
  assert.deepEqual(await save(from(created.value)), { ...saved, replayed: true });

  const edit = (ids: ReturnType<typeof from>) => applyEdit(services, LOCAL_PRINCIPAL, raiseRevision, { ...ids, edits: {}, reassemble: false });
  const edited = await edit(fromInCapitals(saved.value));
  assert.ok(edited.status === 'committed', JSON.stringify(edited));
  assert.deepEqual(await edit(from(saved.value)), { ...edited, replayed: true });

  const { projectId } = created.value;
  const projectIdInCapitals = projectId.toUpperCase();
  const kept = await keepOriginal(services, LOCAL_PRINCIPAL, { projectId: projectIdInCapitals, original });
  assert.ok(kept.status === 'committed');
  assert.deepEqual(await keepOriginal(services, LOCAL_PRINCIPAL, { projectId, original }), { ...kept, replayed: true });

  const opened = await openProject(services, LOCAL_PRINCIPAL, { projectId: projectIdInCapitals });
  assert.ok(opened.status === 'opened');
  assert.equal(opened.project.version.projectId, projectId);
  const downloaded = await getOriginal(services, LOCAL_PRINCIPAL, { projectId: projectIdInCapitals, destinationPath: join(sample.folder, 'copy.pptx') });
  assert.equal(downloaded.status, 'copied');
  assert.equal((await listVersions(services, LOCAL_PRINCIPAL, projectIdInCapitals, { limit: 100, offset: 0 })).length, 3);
});
