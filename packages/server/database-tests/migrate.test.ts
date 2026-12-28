import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { MIGRATION_LOCK, migrate, readMigrations, schemaState } from '../src/db/migrate.ts';
import { openPgDatabase } from '../src/db/pg-database.ts';
import type { Migration } from '../src/db/migrate.ts';
import type { Clock } from '../src/ports.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const FIRST = '0001_first.sql';
const SECOND = '0002_second.sql';
const BOTH_FILES = {
  [FIRST]: 'CREATE TABLE first (id integer);\nINSERT INTO first VALUES (1);',
  [SECOND]: 'CREATE TABLE second (id integer);',
};
const clock: Clock = { now: () => new Date('2026-01-02T03:04:05Z') };

let folder: string;
let testDatabase: TestDatabase;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'briefrender-migrations-'));
  testDatabase = await createTestDatabase();
});
afterEach(async () => {
  await testDatabase.drop();
  await rm(folder, { recursive: true });
});

async function migrationsFrom(files: Record<string, string>): Promise<Migration[]> {
  for (const [name, sql] of Object.entries(files)) {
    await writeFile(join(folder, name), sql);
  }
  return readMigrations(folder);
}

function tableNames(): Promise<string[]> {
  return testDatabase.database.readSnapshot(async (sql) => {
    const rows = await sql.query<{ name: string }>("SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
    return rows.map((row) => row.name);
  });
}

test('applies files in order, once', async () => {
  const migrations = await migrationsFrom(BOTH_FILES);
  assert.deepEqual(await schemaState(testDatabase.database, migrations), { status: 'behind', missing: [FIRST, SECOND] });
  assert.deepEqual(await migrate(testDatabase.database, migrations, clock), { applied: [FIRST, SECOND] });
  assert.deepEqual(await migrate(testDatabase.database, migrations, clock), { applied: [] });
  assert.deepEqual(await schemaState(testDatabase.database, migrations), { status: 'current' });
  assert.deepEqual(await tableNames(), ['first', 'schema_migrations', 'second']);
});

test('a broken file leaves nothing behind', async () => {
  const migrations = await migrationsFrom({ ...BOTH_FILES, [SECOND]: 'CREATE TABLE second (id integer);\nSELECT no_such_column;' });
  const result = await migrate(testDatabase.database, migrations, clock);
  assert.ok('problem' in result);
  assert.match(result.problem, /^Migration 0002_second\.sql failed and was not applied: .* \(42703\)\. The problem is on line 2\.$/);
  assert.deepEqual(await tableNames(), ['first', 'schema_migrations']);
  assert.deepEqual(await schemaState(testDatabase.database, migrations), { status: 'behind', missing: [SECOND] });
});

test('two runs at once apply each file once', async () => {
  const migrations = await migrationsFrom(BOTH_FILES);
  const runs = [migrate(testDatabase.database, migrations, clock), migrate(testDatabase.database, migrations, clock)];
  const applied = (await Promise.all(runs)).flatMap((result) => ('applied' in result ? result.applied : [result.problem]));
  assert.deepEqual(applied.sort(), [FIRST, SECOND]);
  const rows = await testDatabase.database.readSnapshot((sql) => sql.query('SELECT number, name, applied_at FROM schema_migrations ORDER BY number'));
  assert.deepEqual(rows, [{ number: 1, name: FIRST, applied_at: clock.now() }, { number: 2, name: SECOND, applied_at: clock.now() }]);
});

test('an edited file is refused by name', async () => {
  await migrate(testDatabase.database, await migrationsFrom(BOTH_FILES), clock);
  const edited = await migrationsFrom({ [FIRST]: 'CREATE TABLE other (id integer);' });
  assert.deepEqual(await schemaState(testDatabase.database, edited), { status: 'edited', name: FIRST });
  const result = await migrate(testDatabase.database, edited, clock);
  assert.ok('problem' in result && result.problem.includes(FIRST));
});

test('a database one migration ahead of the code is used as it is', async () => {
  const migrations = await migrationsFrom(BOTH_FILES);
  await migrate(testDatabase.database, migrations, clock);
  const olderCode = migrations.slice(0, 1);
  assert.deepEqual(await schemaState(testDatabase.database, olderCode), { status: 'current' });
  assert.deepEqual(await migrate(testDatabase.database, olderCode, clock), { applied: [] });
  assert.deepEqual(await tableNames(), ['first', 'schema_migrations', 'second']);
  const edited = await migrationsFrom({ [FIRST]: 'CREATE TABLE other (id integer);' });
  assert.deepEqual(await schemaState(testDatabase.database, edited.slice(0, 1)), { status: 'edited', name: FIRST });
});

test('a database two migrations ahead of the code is refused', async () => {
  const migrations = await migrationsFrom({ ...BOTH_FILES, '0003_third.sql': 'CREATE TABLE third (id integer);' });
  await migrate(testDatabase.database, migrations, clock);
  const olderCode = migrations.slice(0, 1);
  assert.deepEqual(await schemaState(testDatabase.database, olderCode), { status: 'ahead' });
  assert.deepEqual(await migrate(testDatabase.database, olderCode, clock), { problem: 'This database was made by a newer Briefrender.' });
});

test('a run that waits too long for another says to try again', async () => {
  const migrations = await migrationsFrom(BOTH_FILES);
  const impatient = openPgDatabase(testDatabase.url, { lockMs: 100 });
  await testDatabase.database.write(async (sql) => {
    await sql.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
    const result = await migrate(impatient, migrations, clock);
    assert.ok('problem' in result);
    assert.match(result.problem, /^Migration 0001_first\.sql was not applied: .* Try again\.$/);
  });
  await impatient.close();
});
