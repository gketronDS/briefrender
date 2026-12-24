import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import type { Database } from './database.ts';
import { migrate, readMigrations } from './migrate.ts';

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'briefrender-migrations-'));
});
afterEach(() => rm(folder, { recursive: true }));

async function writeFiles(...names: string[]): Promise<void> {
  await Promise.all(names.map((name) => writeFile(join(folder, name), 'abc')));
}

test('reads the files in number order, with the hash of each', async () => {
  await writeFiles('0002_second.sql', '0001_first.sql', 'notes.txt');
  const sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.deepEqual(await readMigrations(folder), [
    { number: 1, name: '0001_first.sql', sql: 'abc', sha256 },
    { number: 2, name: '0002_second.sql', sql: 'abc', sha256 },
  ]);
});

test('a gap in the numbers is refused', async () => {
  await writeFiles('0001_first.sql', '0003_third.sql');
  await assert.rejects(readMigrations(folder), /^Error: Migration file 0003_third\.sql is out of place: .*0002_/);
});

test('a file that ends its own transaction is refused before anything runs', async () => {
  await writeFile(join(folder, '0001_first.sql'), 'CREATE TABLE a (id integer);\nCOMMIT;\nSELECT no_such_column;');
  const sentence = 'Migration file 0001_first.sql holds the command COMMIT; each file already runs in a transaction of its own, so remove it.';
  await assert.rejects(readMigrations(folder), { message: sentence });
});

test('a badly named file is refused', async () => {
  await writeFiles('0001_first.sql', '2-second.sql');
  await assert.rejects(readMigrations(folder), /^Error: Migration file 2-second\.sql is out of place/);
});

test('a database that does not use UTF-8 is refused', async () => {
  const sql = { query: async <Row>() => [{ server_encoding: 'SQL_ASCII' }] as Row[] };
  const database: Database = { write: (work) => work(sql), readSnapshot: (work) => work(sql), close: async () => {} };
  const result = await migrate(database, [], { now: () => new Date(0) });
  assert.deepEqual(result, { problem: 'The database must use the UTF-8 encoding, but it uses SQL_ASCII.' });
});
