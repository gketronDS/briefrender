import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { openPgDatabase } from '../../../packages/server/src/db/pg-database.ts';
import { createTestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import type { TestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import type { FolderRefusal } from '../src/project-refusal.ts';
import { connectProjects, migrateProjects, readProjectSettings } from '../src/project-services.ts';

const OBJECTS = '/tmp/briefrender-objects-of-a-test';

let testDatabase: TestDatabase;
before(async () => {
  testDatabase = await createTestDatabase();
});
after(() => testDatabase.drop());

const settings = (databaseUrl: string | undefined, objectsFolder: string | undefined = OBJECTS) => (
  readProjectSettings({ BRIEFRENDER_DATABASE_URL: databaseUrl, BRIEFRENDER_OBJECTS_FOLDER: objectsFolder }));

async function refusalOf(databaseUrl: string | undefined, objectsFolder?: string): Promise<FolderRefusal> {
  const connected = await connectProjects(settings(databaseUrl, objectsFolder));
  assert.ok(connected.status === 'refused');
  return connected.refusal;
}

test('a setting that is missing or cannot be right is named, and never shown', async () => {
  const missing = await refusalOf(undefined);
  assert.equal(missing.code, 'setting_missing');
  assert.match(missing.message, /^BRIEFRENDER_DATABASE_URL is not set/);
  assert.match((await refusalOf('postgresql://x', ' ')).message, /^BRIEFRENDER_OBJECTS_FOLDER is not set/);
  for (const [url, folder] of [['mysql://hunter2', OBJECTS], ['postgresql://hunter2', 'relative/hunter2']] as const) {
    const refusal = await refusalOf(url, folder);
    assert.equal(refusal.code, 'setting_invalid');
    assert.doesNotMatch(refusal.message, /hunter2/);
  }
});

test('an objects folder that cannot be used is named by its setting, and one that is not there yet is fine', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'briefrender-objects-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const file = join(scratch, 'a-file');
  await writeFile(file, 'x');
  for (const folder of [file, join(file, 'below')]) {
    assert.deepEqual(await refusalOf('postgresql://x', folder), {
      code: 'setting_invalid',
      message: 'BRIEFRENDER_OBJECTS_FOLDER names a place that cannot be used as a folder (ENOTDIR). See docs/saved-projects.md.',
    });
  }
  for (const folder of [scratch, join(scratch, 'new/folder')]) {
    assert.equal((await refusalOf('postgresql://hunter2@127.0.0.1:1/projects', folder)).code, 'database_unavailable');
  }
});

test('a database that cannot be reached is refused without its address', async () => {
  const refusal = await refusalOf('postgresql://someone:hunter2@127.0.0.1:1/projects');
  assert.equal(refusal.code, 'database_unavailable');
  assert.doesNotMatch(refusal.message, /hunter2|someone|127/);
});

test('the tables are made once, and only a database that has them is used', async () => {
  assert.deepEqual(await refusalOf(testDatabase.url), {
    code: 'database_not_migrated', message: 'The database does not have the tables this version of Briefrender needs. Run: npm run cli -- project migrate',
  });
  // Without the objects folder, which it does not need.
  const first = await migrateProjects(settings(testDatabase.url, ''));
  assert.ok(first.status === 'migrated');
  assert.ok(first.applied.includes('0001_saved_projects.sql'));
  assert.deepEqual(await migrateProjects(settings(testDatabase.url)), { status: 'migrated', applied: [] });

  const connected = await connectProjects(settings(testDatabase.url));
  assert.ok(connected.status === 'connected');
  await connected.close();

  const database = openPgDatabase(testDatabase.url);
  await database.write((sql) => sql.query("INSERT INTO schema_migrations VALUES (9999, 'later', 'x', now())"));
  await database.close();
  assert.deepEqual(await refusalOf(testDatabase.url), { code: 'database_too_new', message: 'This database was made by a newer Briefrender.' });
});
