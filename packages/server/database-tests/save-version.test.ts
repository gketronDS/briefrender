import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { MutationOutcome } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { openProject } from '../src/projects/open-project.ts';
import type { PreparedVersion } from '../src/projects/prepare-version.ts';
import type { ProjectServices } from '../src/projects/project-services.ts';
import type { ProjectRefusal } from '../src/projects/refusals.ts';
import { saveVersion } from '../src/projects/save-version.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { sampleScene } from '../src/testing/sample-documents.ts';
import { countRows } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

let testDatabase: TestDatabase;
let sample: SampleProject;
let first: VersionRef;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});
beforeEach(async () => {
  first = committed(await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared: sampleVersion(sample.picture), original: null }));
});

function committed(outcome: MutationOutcome<VersionRef>, replayed = false): VersionRef {
  assert.ok(outcome.status === 'committed', JSON.stringify(outcome));
  assert.equal(outcome.replayed, replayed);
  const { projectId, versionNumber, versionId } = outcome.value;
  return { projectId, versionNumber, versionId };
}

function refusalOf(outcome: MutationOutcome<VersionRef>): ProjectRefusal {
  assert.ok(outcome.status === 'refused', JSON.stringify(outcome));
  return outcome.refusal;
}

const withOutline = (outline: string): PreparedVersion => sampleVersion(sample.picture, { plan: { outline } });

function save(from: VersionRef, prepared: PreparedVersion, services: ProjectServices = sample.services): Promise<MutationOutcome<VersionRef>> {
  return saveVersion(services, LOCAL_PRINCIPAL, { projectId: from.projectId, expectedVersionId: from.versionId, prepared });
}

const rows = () => countRows(testDatabase.database, ['project_versions', 'decks', 'objects', 'mutation_receipts']);

test('a new plan becomes version 2, uploads nothing, and version 1 stays', async () => {
  const noUpload = async () => { throw new Error('a file was uploaded'); };
  const services = { ...sample.services, objects: { ...sample.services.objects, putFile: noUpload } };
  const second = committed(await save(first, withOutline('Changed'), services));
  assert.deepEqual([second.projectId, second.versionNumber], [first.projectId, 2]);
  for (const [version, plan] of [[first, withOutline('Intro')], [second, withOutline('Changed')]] as const) {
    const opened = await openProject(services, LOCAL_PRINCIPAL, { projectId: first.projectId, versionNumber: version.versionNumber });
    assert.ok(opened.status === 'opened');
    assert.deepEqual([opened.project.version, opened.project.headVersion, opened.project.planText], [version, 2, plan.planText]);
  }
});

test('nothing changed is refused', async () => {
  assert.deepEqual(refusalOf(await save(first, withOutline('Intro'))), { code: 'nothing_changed', message: 'Nothing has changed since version 1, so there is nothing to save.' });
});

test('an old version is refused, with the newest version and what changed since', async () => {
  const second = committed(await save(first, withOutline('Second')));
  const scenes = [sampleScene('s1', { duration: 5 }), sampleScene('s2'), sampleScene('s3')];
  const third = committed(await save(second, sampleVersion(sample.picture, { plan: { outline: 'Second', scenes } })));
  const before = await rows();
  assert.deepEqual(refusalOf(await save(first, withOutline('Late'))), {
    code: 'stale_version',
    message: 'Not saved: the project is now at version 3 (changed: "/outline", "/scenes/s1/duration"), and your copy started from version 1.',
    newest: { number: 3, id: third.versionId },
    changedPaths: ['/outline', '/scenes/s1/duration'],
  });
  assert.deepEqual(await rows(), before);
});
