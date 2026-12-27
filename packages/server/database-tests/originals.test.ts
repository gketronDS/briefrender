import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { keepOriginal } from '../src/projects/keep-original.ts';
import type { OriginalFile } from '../src/projects/original-file.ts';
import { storedObject } from '../src/projects/project-services.ts';
import { saveVersion } from '../src/projects/save-version.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { countRows } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion, writeOriginal } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

let testDatabase: TestDatabase;
let sample: SampleProject;
let version: VersionRef;
let original: OriginalFile;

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
  const prepared = sampleVersion(sample.picture, { deck: { source: written.source } });
  const outcome = await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared, original: null });
  assert.ok(outcome.status === 'committed');
  version = outcome.value;
});

const keep = (file: OriginalFile, principal = LOCAL_PRINCIPAL, projectId = version.projectId, mutationId?: string) => (
  keepOriginal(sample.services, principal, { projectId, original: file, mutationId }));

async function saveDeckFrom(fileName: string): Promise<OriginalFile> {
  const { original: file, source } = await writeOriginal(sample.folder, fileName);
  const prepared = sampleVersion(sample.picture, { deck: { source } });
  const outcome = await saveVersion(sample.services, LOCAL_PRINCIPAL, { projectId: version.projectId, expectedVersionId: version.versionId, prepared });
  assert.ok(outcome.status === 'committed');
  version = outcome.value;
  return file;
}

const refusalCode = (outcome: { status: string; refusal?: { code: string } }) => outcome.refusal?.code ?? outcome.status;
const rows = () => countRows(testDatabase.database, ['project_originals', 'objects', 'mutation_receipts', 'project_versions']);

test('a file that is not the original is refused, and nothing is stored', async () => {
  const before = await rows();
  const { original: other } = await writeOriginal(sample.folder, 'other.pptx');
  assert.equal(refusalCode(await keep(other)), 'original_mismatch');
  assert.equal(await sample.services.objects.has(storedObject(LOCAL_PRINCIPAL, other)), false);
  assert.deepEqual(await rows(), before);
});

test('a request id that is reused for another file is refused', async () => {
  const mutationId = randomUUID();
  await keep(original, LOCAL_PRINCIPAL, version.projectId, mutationId);
  const other = await saveDeckFrom('reused.pptx');
  assert.equal(refusalCode(await keep(other, LOCAL_PRINCIPAL, version.projectId, mutationId)), 'mutation_reused');
});

test('keeping it again is harmless, also under another name and after a newer version', async () => {
  const first = await keep(original);
  assert.deepEqual(first, { status: 'committed', value: { projectId: version.projectId, sha256: original.sha256 }, replayed: false });
  assert.equal((await keep({ ...original, fileName: 'renamed.pptx' })).status, 'committed');
  await saveDeckFrom('another-deck.pptx');
  const before = await rows();
  assert.deepEqual(await keep(original), { ...first, replayed: true });
  assert.deepEqual(await rows(), before);
});
