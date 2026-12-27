import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { MutationOutcome } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { applyEdit } from '../src/projects/apply-edit.ts';
import type { EditPlan, EditToApply } from '../src/projects/apply-edit.ts';
import { createProject } from '../src/projects/create-project.ts';
import { openProject } from '../src/projects/open-project.ts';
import type { PreparedVersion } from '../src/projects/prepare-version.ts';
import type { ProjectServices } from '../src/projects/project-services.ts';
import type { ProjectRefusal } from '../src/projects/refusals.ts';
import type { NextVersionRef, VersionRef } from '../src/projects/version-ref.ts';
import { countRows } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

// Stands in for the real edit rules, which live in an app: it gives the plan another outline.
const setOutline: EditPlan = async (plan, _deck, edits) => {
  const { outline } = edits as { outline: string };
  return { status: 'edited', plan: { ...plan, outline, revision: plan.revision + 1 } };
};
const neverEdit: EditPlan = async () => { throw new Error('the edit was worked out'); };

let testDatabase: TestDatabase;
let sample: SampleProject;
let services: ProjectServices;
let first: VersionRef;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
  // An edit changes no file, so it must work where the job's files are not.
  const noFiles = async () => { throw new Error('a file was used'); };
  services = { ...sample.services, objects: { putFile: noFiles, getFile: noFiles, has: noFiles } };
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});
beforeEach(async () => {
  first = await create(sampleVersion(sample.picture));
});

async function create(prepared: PreparedVersion): Promise<VersionRef> {
  const outcome = await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared, original: null });
  assert.ok(outcome.status === 'committed');
  return outcome.value;
}

function edit(changes: Partial<EditToApply> = {}, editPlan = setOutline): Promise<MutationOutcome<NextVersionRef>> {
  const { projectId, versionId: expectedVersionId } = first;
  return applyEdit(services, LOCAL_PRINCIPAL, editPlan, { projectId, expectedVersionId, edits: { outline: 'New' }, reassemble: false, ...changes });
}

function refusalOf(outcome: MutationOutcome<NextVersionRef>): ProjectRefusal {
  assert.ok(outcome.status === 'refused', JSON.stringify(outcome));
  return outcome.refusal;
}

const rows = () => countRows(testDatabase.database, ['project_versions', 'decks', 'mutation_receipts']);

test('an edit becomes the next version, with what was asked for', async () => {
  const outcome = await edit({ reassemble: true });
  assert.ok(outcome.status === 'committed');
  assert.deepEqual([outcome.value.versionNumber, outcome.value.planRevision, outcome.replayed], [2, 1, false]);
  const opened = await openProject(services, LOCAL_PRINCIPAL, { projectId: first.projectId });
  assert.ok(opened.status === 'opened' && opened.project.planText !== null);
  assert.equal(JSON.parse(opened.project.planText).outline, 'New');
  assert.deepEqual(opened.project.files.map((file) => file.path), ['assets/a.png']);
  const [saved] = await testDatabase.database.readSnapshot((sql) => sql.query(
    'SELECT reason, changed_paths, edit_request FROM project_versions WHERE id = $1', [outcome.value.versionId]));
  assert.deepEqual(saved, { reason: 'edited', changed_paths: ['/outline'], edit_request: { edits: { outline: 'New' }, reassemble: true } });
});

test('a refused edit saves nothing and gives every reason', async () => {
  const before = await rows();
  const refuse = (...messages: string[]): EditPlan => async () => ({ status: 'refused', issues: messages.map((message) => ({ message })) });
  assert.deepEqual(refusalOf(await edit({}, refuse('One.', 'Two.', 'Three.'))), {
    code: 'edit_refused', message: 'The edit was refused: One. There are 2 more problems.', reasons: ['One.', 'Two.', 'Three.'],
  });
  assert.equal(refusalOf(await edit({}, refuse('One.'))).message, 'The edit was refused: One.');
  assert.deepEqual(await rows(), before);
});

test('a stale edit is refused before it is worked out', async () => {
  await edit();
  const refusal = refusalOf(await edit({ edits: { outline: 'Late' } }, neverEdit));
  assert.deepEqual([refusal.code, refusal.newest?.number, refusal.changedPaths], ['stale_version', 2, ['/outline']]);
});
