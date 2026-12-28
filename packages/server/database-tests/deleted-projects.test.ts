// What is left of a project after its rows are deleted: the receipts of its requests. No
// operation deletes yet, so these tests delete the rows themselves.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { openProject } from '../src/projects/open-project.ts';
import { countRows } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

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

async function deleteProjectRows(projectId: string): Promise<void> {
  await testDatabase.database.write(async (sql) => {
    const values = [LOCAL_PRINCIPAL.workspaceId, projectId];
    for (const table of ['project_originals', 'project_versions', 'deck_files', 'decks']) {
      await sql.query(`DELETE FROM ${table} WHERE workspace_id = $1 AND project_id = $2`, values);
    }
    await sql.query('DELETE FROM projects WHERE workspace_id = $1 AND id = $2', values);
  });
}

test('a repeated old create request gets its first answer, and does not make a deleted project again', async () => {
  const create = () => createProject(sample.services, LOCAL_PRINCIPAL, { name: 'Review', prepared: sampleVersion(sample.picture), original: null });
  const first = await create();
  assert.ok(first.status === 'committed');
  await deleteProjectRows(first.value.projectId);
  assert.deepEqual(await create(), { ...first, replayed: true });
  assert.deepEqual(await countRows(testDatabase.database, ['projects', 'mutation_receipts']), { projects: 0, mutation_receipts: 1 });
  const opened = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId: first.value.projectId });
  assert.ok(opened.status === 'refused' && opened.refusal.code === 'project_not_found');
});

test('a receipt still belongs to a workspace that exists', async () => {
  const insertReceipt = "INSERT INTO mutation_receipts VALUES ($1, 'local', 'id-1', 'createProject', 'hash', $2, '{}', now())";
  const attempt = testDatabase.database.write((sql) => sql.query(insertReceipt, [randomUUID(), randomUUID()]));
  await assert.rejects(attempt, { constraint: 'mutation_receipts_workspace_id_fkey' });
});
