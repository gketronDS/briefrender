import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { ORIGINAL_MEDIA_TYPE } from '../src/projects/original-file.ts';
import type { OriginalFile } from '../src/projects/original-file.ts';
import type { PreparedVersion } from '../src/projects/prepare-version.ts';
import { storedObject } from '../src/projects/project-services.ts';
import { countRows } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion, writeOriginal } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

let testDatabase: TestDatabase;
let sample: SampleProject;
let original: OriginalFile;
let prepared: PreparedVersion;
let testNumber = 0;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});
beforeEach(async () => {
  testNumber += 1;
  const written = await writeOriginal(sample.folder, `review-${testNumber}.pptx`);
  original = written.original;
  prepared = sampleVersion(sample.picture, { deck: { source: written.source } });
});

const create = (input: { original: OriginalFile | null; mutationId?: string }) => (
  createProject(sample.services, LOCAL_PRINCIPAL, { name: 'Review', prepared, ...input }));
const rows = () => countRows(testDatabase.database, ['projects', 'project_originals', 'objects', 'mutation_receipts']);

test('the original is stored beside the project', async () => {
  const outcome = await create({ original });
  assert.ok(outcome.status === 'committed');
  const saved = await testDatabase.database.readSnapshot((sql) => sql.query(
    `SELECT original.file_name, object.media_type, object.size_bytes FROM project_originals AS original
     JOIN objects AS object ON object.sha256 = original.object_sha256 WHERE original.project_id = $1`,
    [outcome.value.projectId],
  ));
  assert.deepEqual(saved, [{ file_name: original.fileName, media_type: ORIGINAL_MEDIA_TYPE, size_bytes: String(original.sizeBytes) }]);
  assert.equal(await sample.services.objects.has(storedObject(LOCAL_PRINCIPAL, original)), true);
  assert.deepEqual(await create({ original }), { ...outcome, replayed: true });
});

test('a file that is not the original of this deck is refused, and nothing is stored', async () => {
  const before = await rows();
  const { original: other } = await writeOriginal(sample.folder, 'other.pptx');
  const outcome = await create({ original: other });
  assert.ok(outcome.status === 'refused' && outcome.refusal.code === 'original_mismatch');
  assert.deepEqual(await rows(), before);
  assert.equal(await sample.services.objects.has(storedObject(LOCAL_PRINCIPAL, other)), false);
});

test('an original whose bytes have changed on disk saves nothing', async () => {
  const before = await rows();
  await writeOriginal(sample.folder, 'changed.pptx');
  const changed = { ...original, sourcePath: `${sample.folder}/changed.pptx` };
  await assert.rejects(create({ original: changed }), { code: 'content_mismatch' });
  assert.deepEqual(await rows(), before);
});

test('the same original under another name is the same request, and keeps its first name', async () => {
  const outcome = await create({ original });
  assert.ok(outcome.status === 'committed');
  const before = await rows();
  assert.deepEqual(await create({ original: { ...original, fileName: 'review (1).pptx' } }), { ...outcome, replayed: true });
  assert.deepEqual(await rows(), before);
});

test('one request id with and without the original is not the same request', async () => {
  const mutationId = `id-${testNumber}`;
  assert.equal((await create({ original, mutationId })).status, 'committed');
  const outcome = await create({ original: null, mutationId });
  assert.ok(outcome.status === 'refused' && outcome.refusal.code === 'mutation_reused');
});
