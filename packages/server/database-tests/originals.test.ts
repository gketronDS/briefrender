import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import type { Principal } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { getOriginal } from '../src/projects/get-original.ts';
import { keepOriginal } from '../src/projects/keep-original.ts';
import { openProject } from '../src/projects/open-project.ts';
import { ORIGINAL_MEDIA_TYPE } from '../src/projects/original-file.ts';
import type { OriginalFile } from '../src/projects/original-file.ts';
import { storedObject } from '../src/projects/project-services.ts';
import { saveVersion } from '../src/projects/save-version.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { countRows } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion, writeOriginal } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const STRANGER: Principal = { ...LOCAL_PRINCIPAL, workspaceId: randomUUID() };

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

async function download(principal = LOCAL_PRINCIPAL, projectId = version.projectId) {
  const destinationPath = join(sample.folder, randomUUID());
  const result = await getOriginal(sample.services, principal, { projectId, destinationPath });
  const isWritten = await access(destinationPath).then(() => true, () => false);
  return { result, content: isWritten ? await readFile(destinationPath, 'utf8') : null };
}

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

test('an original that is kept later can be downloaded, byte for byte', async () => {
  assert.deepEqual(await download(), {
    result: { status: 'refused', refusal: { code: 'original_not_found', message: 'The original PowerPoint file of this project is not kept.' } },
    content: null,
  });
  assert.deepEqual(await keep(original), { status: 'committed', value: { projectId: version.projectId, sha256: original.sha256 }, replayed: false });
  const { fileName, sha256, sizeBytes } = original;
  assert.deepEqual(await download(), {
    result: { status: 'copied', original: { fileName, sha256, sizeBytes, mediaType: ORIGINAL_MEDIA_TYPE } },
    content: await readFile(original.sourcePath, 'utf8'),
  });
  const opened = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId: version.projectId });
  assert.ok(opened.status === 'opened' && opened.project.hasOriginal);
  assert.deepEqual([opened.project.headVersion, opened.project.files.length], [1, 1]);
});

test('keeping it again is harmless, also under another name and after a newer version', async () => {
  const first = await keep(original);
  assert.equal(first.status, 'committed');
  assert.equal((await keep({ ...original, fileName: 'renamed.pptx' })).status, 'committed');
  await saveDeckFrom('another-deck.pptx');
  const before = await rows();
  assert.deepEqual(await keep(original), { ...first, replayed: true });
  assert.deepEqual(await rows(), before);
  const { result } = await download();
  assert.ok(result.status === 'copied');
  assert.equal(result.original.fileName, original.fileName);
});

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

test('of two originals, the download is the one of the newest deck', async () => {
  await keep(original);
  const second = await saveDeckFrom('second.pptx');
  await keep(second);
  const { result } = await download();
  assert.ok(result.status === 'copied');
  assert.equal(result.original.fileName, 'second.pptx');
});

test('another workspace can neither keep nor download, and is told what an unknown id is told', async () => {
  await keep(original);
  const before = await rows();
  const unknown = await keep(original, LOCAL_PRINCIPAL, randomUUID());
  assert.equal(refusalCode(unknown), 'project_not_found');
  assert.deepEqual(await keep(original, STRANGER), unknown);
  assert.equal(await sample.services.objects.has(storedObject(STRANGER, original)), false);
  const notDownloaded = await download(LOCAL_PRINCIPAL, 'not-an-id');
  assert.deepEqual(notDownloaded, { result: unknown, content: null });
  assert.deepEqual(await download(STRANGER), notDownloaded);
  assert.deepEqual(await rows(), before);
});
