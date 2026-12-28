// The regular check that stored files are still there and unchanged.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { LOCAL_PRINCIPAL, ObjectStoreError, objectKey } from '../src/ports.ts';
import type { ObjectStore } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import type { LocalFile } from '../src/projects/deck-files.ts';
import { createSampleProject, sampleVersion, writeLocalFile, writeOriginal } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';
import { checkStoredFiles } from '../src/upkeep/check-stored-files.ts';
import type { FilePlace } from '../src/upkeep/check-stored-files.ts';
import { TABLES_THAT_USE_FILES } from '../src/upkeep/file-uses.ts';

const NO_LIMITS = { maxFiles: 100, maxBytes: 1_000_000 };
const { workspaceId } = LOCAL_PRINCIPAL;

let testDatabase: TestDatabase;
let sample: SampleProject;

beforeEach(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
});
afterEach(async () => {
  await sample.remove();
  await testDatabase.drop();
});

async function saveProject(name: string, picture: LocalFile): Promise<string> {
  const created = await createProject(sample.services, LOCAL_PRINCIPAL, { name, prepared: sampleVersion(picture), original: null });
  assert.ok(created.status === 'committed');
  return created.value.projectId;
}

function storedPath(sha256: string): string {
  return join(sample.folder, 'store', objectKey(workspaceId, sha256));
}

test('intact files give no problems', async () => {
  await saveProject('Review', sample.picture);
  const report = await checkStoredFiles(sample.services, null, NO_LIMITS);
  assert.deepEqual(report, { checkedFiles: 1, checkedBytes: sample.picture.sizeBytes, problems: [], next: null });
});

test('a damaged file is reported with every project that uses it', async () => {
  const projectIds = [await saveProject('First', sample.picture), await saveProject('Second', sample.picture)].sort();
  const { sha256, sizeBytes } = sample.picture;
  await writeFile(storedPath(sha256), 'x'.repeat(sizeBytes)); // The right size, the wrong content.
  const { problems } = await checkStoredFiles(sample.services, null, NO_LIMITS);
  assert.deepEqual(problems, [{ workspaceId, sha256, kind: 'damaged', projectIds }]);
});

test('a missing original upload is reported', async () => {
  const { original, source } = await writeOriginal(sample.folder, 'slides.pptx');
  const prepared = sampleVersion(sample.picture, { deck: { source } });
  const created = await createProject(sample.services, LOCAL_PRINCIPAL, { name: 'Review', prepared, original });
  assert.ok(created.status === 'committed');
  await rm(storedPath(original.sha256));
  const { problems, checkedFiles } = await checkStoredFiles(sample.services, null, NO_LIMITS);
  assert.equal(checkedFiles, 2);
  assert.deepEqual(problems, [{ workspaceId, sha256: original.sha256, kind: 'missing', projectIds: [created.value.projectId] }]);
});

test('several limited calls check every file once, and then start again', async () => {
  for (const name of ['a', 'b', 'c', 'd']) {
    await saveProject(name, await writeLocalFile(sample.folder, `assets/${name}.png`, `picture ${name}`));
  }
  for (const limits of [{ maxFiles: 1, maxBytes: 1_000_000 }, { maxFiles: 100, maxBytes: 1 }, { maxFiles: 3, maxBytes: 1_000_000 }]) {
    let checkedFiles = 0;
    let place: FilePlace | null = null;
    do {
      const report = await checkStoredFiles(sample.services, place, limits);
      checkedFiles += report.checkedFiles;
      place = report.next;
    } while (place !== null);
    assert.equal(checkedFiles, 4, JSON.stringify(limits));
  }
});

test('the files of every workspace are checked', async () => {
  await saveProject('Review', sample.picture);
  const otherWorkspace = randomUUID();
  const { sha256 } = sample.picture;
  await testDatabase.database.write(async (sql) => {
    await sql.query("INSERT INTO workspaces VALUES ($1, 'Other', now())", [otherWorkspace]);
    await sql.query("INSERT INTO objects VALUES ($1, $2, 3, 'image/png', $3, now())", [otherWorkspace, sha256, objectKey(otherWorkspace, sha256)]);
  });
  const { problems, checkedFiles } = await checkStoredFiles(sample.services, null, NO_LIMITS);
  assert.equal(checkedFiles, 2);
  assert.deepEqual(problems, [{ workspaceId: otherWorkspace, sha256, kind: 'missing', projectIds: [] }]);
});

test('a storage error on one file does not hide a problem in the next', async () => {
  const other = await writeLocalFile(sample.folder, 'assets/b.png', 'another picture');
  await saveProject('First', sample.picture);
  await saveProject('Second', other);
  await rm(storedPath(other.sha256));
  const objects: ObjectStore = {
    ...sample.services.objects,
    checkFile: async (object) => {
      if (object.sha256 === sample.picture.sha256) {
        throw new ObjectStoreError('storage_failed', 'The file could not be read (EIO).');
      }
      await sample.services.objects.checkFile(object);
    },
  };
  const { problems } = await checkStoredFiles({ ...sample.services, objects }, null, NO_LIMITS);
  const kinds = new Map(problems.map(({ sha256, kind }) => [sha256, kind]));
  assert.deepEqual(kinds.get(sample.picture.sha256), 'unreadable');
  assert.deepEqual(kinds.get(other.sha256), 'missing');
});

test('a file that is deleted on purpose during the check is not a problem', async () => {
  const file = await writeLocalFile(sample.folder, 'assets/unused.png', 'unused');
  const { sha256 } = file;
  await testDatabase.database.write((sql) => (
    sql.query("INSERT INTO objects VALUES ($1, $2, 6, 'image/png', $3, now())", [workspaceId, sha256, objectKey(workspaceId, sha256)])));
  const objects: ObjectStore = {
    ...sample.services.objects,
    checkFile: async (object) => {
      await testDatabase.database.write((sql) => sql.query('DELETE FROM objects WHERE sha256 = $1', [sha256]));
      await sample.services.objects.checkFile(object);
    },
  };
  const { problems } = await checkStoredFiles({ ...sample.services, objects }, null, NO_LIMITS);
  assert.deepEqual(problems, []);
});

test('a file that is deleted and then saved again during the check is not a problem', async () => {
  const { picture } = sample;
  await saveProject('First', picture);
  await rm(storedPath(picture.sha256));
  let looks = 0;
  const objects: ObjectStore = {
    ...sample.services.objects,
    checkFile: async (object) => {
      looks += 1;
      if (looks === 2) {
        await saveProject('Second', picture);
      }
      await sample.services.objects.checkFile(object);
    },
  };
  const { problems } = await checkStoredFiles({ ...sample.services, objects }, null, NO_LIMITS);
  assert.deepEqual(problems, []);
});

test('limits of zero or less are refused', async () => {
  for (const limits of [{ maxFiles: 0, maxBytes: 1 }, { maxFiles: 1, maxBytes: 0 }, { maxFiles: 1, maxBytes: Number.NaN }]) {
    await assert.rejects(checkStoredFiles(sample.services, null, limits), /limits above zero/);
  }
});

// Fails when a migration adds a table that names stored files and file-uses.ts does not know it.
test('every table that names a stored file is searched', async () => {
  const tables = await testDatabase.database.readSnapshot((sql) => sql.query<{ name: string }>(
    `SELECT conrelid::regclass::text AS name FROM pg_constraint
     WHERE contype = 'f' AND confrelid = 'objects'::regclass ORDER BY name`,
  ));
  assert.deepEqual(tables.map((table) => table.name), [...TABLES_THAT_USE_FILES].sort());
});
