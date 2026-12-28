import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { MutationOutcome } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import type { Principal } from '../src/ports.ts';
import { applyEdit } from '../src/projects/apply-edit.ts';
import { createProject } from '../src/projects/create-project.ts';
import { documentText, sha256Hex } from '../src/projects/document-text.ts';
import { insertVersion } from '../src/projects/insert-version.ts';
import { openProject } from '../src/projects/open-project.ts';
import type { PreparedVersion } from '../src/projects/prepare-version.ts';
import type { ProjectServices } from '../src/projects/project-services.ts';
import type { ProjectRefusal } from '../src/projects/refusals.ts';
import { saveVersion } from '../src/projects/save-version.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { samplePlan, sampleScene } from '../src/testing/sample-documents.ts';
import { countRows } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion, writeLocalFile } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const STRANGER: Principal = { ...LOCAL_PRINCIPAL, workspaceId: randomUUID() };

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

test('a new deck comes with its files, and going back to an earlier deck stores nothing twice', async () => {
  const picture = await writeLocalFile(sample.folder, 'assets/second.png', randomUUID());
  const second = committed(await save(first, sampleVersion(picture)));
  const opened = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId: first.projectId });
  assert.ok(opened.status === 'opened');
  assert.deepEqual(opened.project.files.map((file) => file.path), ['assets/second.png']);
  const before = await rows();
  assert.equal(committed(await save(second, sampleVersion(sample.picture))).versionNumber, 3);
  assert.equal((await rows()).decks, before.decks);
});

test('a scene id with half a character pair is saved, and the list of changes still names it', async () => {
  const withDuration = (duration: number) => sampleVersion(sample.picture, { plan: { scenes: [sampleScene('a\ud800', { duration }), sampleScene('a\ud801')] } });
  const second = committed(await save(first, withDuration(4)));
  committed(await save(second, withDuration(5)));
  assert.deepEqual(refusalOf(await save(second, withDuration(6))).changedPaths, ['/scenes/a~ud800/duration']);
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

test('a repeat is not stale, even after version 3, and even when its files are gone', async () => {
  const picture = await writeLocalFile(sample.folder, 'assets/gone.png', randomUUID());
  const withNewDeck = sampleVersion(picture);
  const second = committed(await save(first, withNewDeck));
  committed(await save(second, withOutline('Third')));
  const gone = { ...withNewDeck, files: withNewDeck.files.map((file) => ({ ...file, sourcePath: 'gone' })) };
  assert.deepEqual(committed(await save(first, gone), true), second);
});

// As if an earlier Briefrender, with a wider contract, had saved this plan as the next version.
async function saveEarlierPlan(from: VersionRef, planJson: unknown): Promise<VersionRef> {
  const { deckSha256 } = sampleVersion(sample.picture);
  const planText = documentText(planJson);
  const version = { projectId: from.projectId, versionNumber: from.versionNumber + 1, versionId: randomUUID() };
  await testDatabase.database.write(async (sql) => {
    await insertVersion(sql, LOCAL_PRINCIPAL, {
      projectId: version.projectId, number: version.versionNumber, id: version.versionId, reason: 'saved', deckSha256,
      planSha256: sha256Hex(planText), planRevision: 0, planText, editRequest: null, changedPaths: ['/plan'], createdAt: new Date(),
    });
    await sql.query('UPDATE projects SET head_version = $1 WHERE id = $2', [version.versionNumber, version.projectId]);
  });
  return version;
}

test('a project whose saved plan no longer fits the contract can be saved, and cannot be edited', async () => {
  const second = await saveEarlierPlan(first, samplePlan({ total_duration: '12' }));
  const input = { projectId: second.projectId, expectedVersionId: second.versionId, edits: {}, reassemble: false };
  const neverEdit = async () => { throw new Error('the edit was worked out'); };
  assert.deepEqual(refusalOf(await applyEdit(sample.services, LOCAL_PRINCIPAL, neverEdit, input)), {
    code: 'edit_refused',
    message: 'The saved plan does not have the form that this Briefrender expects, so it cannot be edited. Save a new plan to go on.',
  });
  const third = committed(await save(second, withOutline('Third')));
  const refusal = refusalOf(await save(second, withOutline('Late')));
  assert.deepEqual([third.versionNumber, refusal.changedPaths], [3, ['/outline', '/total_duration']]);
});

test('a version of another project or another history is refused', async () => {
  const other = committed(await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared: withOutline('Other'), original: null }));
  const before = await rows();
  for (const versionId of [other.versionId, randomUUID(), 'not-an-id']) {
    const refusal = refusalOf(await save({ ...first, versionId }, withOutline('Changed')));
    assert.deepEqual(refusal, { code: 'version_not_found', message: 'Not saved: this project has no version with the id your copy started from.' });
  }
  assert.deepEqual(await rows(), before);
});

test('another workspace cannot save, and is told what an unknown id is told', async () => {
  const before = await rows();
  const input = { projectId: first.projectId, expectedVersionId: first.versionId, prepared: withOutline('Changed') };
  const unknown = await saveVersion(sample.services, LOCAL_PRINCIPAL, { ...input, projectId: randomUUID() });
  assert.equal(refusalOf(unknown).code, 'project_not_found');
  assert.deepEqual(await saveVersion(sample.services, STRANGER, input), unknown);
  assert.deepEqual(await saveVersion(sample.services, LOCAL_PRINCIPAL, { ...input, projectId: 'not-an-id' }), unknown);
  assert.deepEqual(await rows(), before);
});
