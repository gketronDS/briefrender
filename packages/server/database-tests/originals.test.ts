import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import type { Principal } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { findOriginal } from '../src/projects/find-original.ts';
import { getOriginal } from '../src/projects/get-original.ts';
import { keepOriginal } from '../src/projects/keep-original.ts';
import { listProjects } from '../src/projects/list-projects.ts';
import { openProject } from '../src/projects/open-project.ts';
import { ORIGINAL_MEDIA_TYPE } from '../src/projects/original-file.ts';
import type { OriginalFile } from '../src/projects/original-file.ts';
import type { PreparedVersion } from '../src/projects/prepare-version.ts';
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
  await save(sampleVersion(sample.picture, { deck: { source } }));
  return file;
}

async function save(prepared: PreparedVersion): Promise<void> {
  const outcome = await saveVersion(sample.services, LOCAL_PRINCIPAL, { projectId: version.projectId, expectedVersionId: version.versionId, prepared });
  assert.ok(outcome.status === 'committed');
  version = outcome.value;
}

const refusalCode = (outcome: { status: string; refusal?: { code: string } }) => outcome.refusal?.code ?? outcome.status;
const rows = () => countRows(testDatabase.database, ['project_originals', 'objects', 'mutation_receipts', 'project_versions']);

test('an original that is kept later can be downloaded, byte for byte', async () => {
  assert.deepEqual(await download(), {
    result: { status: 'refused', refusal: { code: 'original_not_found', message: 'The original PowerPoint file of the newest version is not kept.' } },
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
});

test('keeping it again under another name keeps its first name', async () => {
  await keep(original);
  await keep({ ...original, fileName: 'renamed.pptx' });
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

// What opening, the list and the download each say about the original.
async function originalAsSeen(versionNumber?: number): Promise<unknown[]> {
  const { projectId } = version;
  const opened = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId, versionNumber });
  assert.ok(opened.status === 'opened');
  const listed = (await listProjects(sample.services, LOCAL_PRINCIPAL, { limit: 100, offset: 0 })).find((project) => project.id === projectId);
  const { result } = await download();
  return [opened.project.hasOriginal, listed?.hasOriginal, result.status === 'copied' ? result.original.fileName : result.refusal.code];
}

test('the original is the file that the newest deck was read from, never an older one', async () => {
  await keep(original);
  assert.deepEqual(await originalAsSeen(), [true, true, original.fileName]);
  const firstDeck = sampleVersion(sample.picture, { deck: { source: { format: 'pptx', filename: original.fileName, sha256: original.sha256 } } });
  const second = await saveDeckFrom('second.pptx');
  assert.deepEqual(await originalAsSeen(), [false, false, 'original_not_found']);
  assert.deepEqual(await originalAsSeen(1), [false, false, 'original_not_found']);
  await keep(second);
  assert.deepEqual(await originalAsSeen(), [true, true, 'second.pptx']);
  await save(firstDeck);
  assert.deepEqual(await originalAsSeen(), [true, true, original.fileName]);
  await save(sampleVersion(sample.picture));
  assert.deepEqual(await originalAsSeen(), [false, false, 'original_not_found']);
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

test('a kept original is found by its hash, also for a deck that is not the newest any more', async () => {
  const find = (sha256: string, principal = LOCAL_PRINCIPAL, projectId = version.projectId) => findOriginal(sample.services, principal, { projectId, sha256 });
  assert.equal(await find(original.sha256), null);
  await keep(original);
  const newer = await saveDeckFrom('newer.pptx');
  const expected = { fileName: original.fileName, object: storedObject(LOCAL_PRINCIPAL, { ...original, mediaType: ORIGINAL_MEDIA_TYPE }) };
  assert.deepEqual(await find(original.sha256), expected);
  assert.deepEqual(await find(original.sha256, LOCAL_PRINCIPAL, version.projectId.toUpperCase()), expected);
  assert.equal(await find(newer.sha256), null);
  assert.equal(await find(original.sha256, STRANGER), null);
  assert.equal(await find(original.sha256, LOCAL_PRINCIPAL, 'not an id'), null);
});
