import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { SqlRunner } from '../src/db/database.ts';
import { openPgDatabase } from '../src/db/pg-database.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

let testDatabase: TestDatabase;

before(async () => {
  testDatabase = await createTestDatabase();
  await testDatabase.database.write((sql) => sql.query('CREATE TABLE notes (id integer PRIMARY KEY, body text NOT NULL)'));
});
beforeEach(() => testDatabase.database.write((sql) => sql.query('DELETE FROM notes')));
after(() => testDatabase.drop());

async function addNote(sql: SqlRunner, id: number, body = 'text'): Promise<void> {
  await sql.query('INSERT INTO notes (id, body) VALUES ($1, $2)', [id, body]);
}

async function countNotes(sql: SqlRunner): Promise<number> {
  const rows = await sql.query<{ count: number }>('SELECT count(*)::integer AS count FROM notes');
  return rows[0].count;
}

function savedNotes(): Promise<number> {
  return testDatabase.database.readSnapshot(countNotes);
}

test('a finished function is saved and its value is returned', async () => {
  const value = await testDatabase.database.write(async (sql) => {
    await addNote(sql, 1);
    return 'done';
  });
  assert.equal(value, 'done');
  assert.equal(await savedNotes(), 1);
});

test('a failed function leaves nothing behind', async () => {
  const failure = new Error('stop here');
  const attempt = testDatabase.database.write(async (sql) => {
    await addNote(sql, 1);
    throw failure;
  });
  await assert.rejects(attempt, (error) => error === failure);
  assert.equal(await savedNotes(), 0);
});

test('a snapshot does not see a later commit', async () => {
  const { database } = testDatabase;
  const counts = await database.readSnapshot(async (sql) => {
    const first = await countNotes(sql);
    await database.write((other) => addNote(other, 1));
    return [first, await countNotes(sql)];
  });
  assert.deepEqual(counts, [0, 0]);
  assert.equal(await savedNotes(), 1);
});

test('a snapshot cannot write', async () => {
  await assert.rejects(testDatabase.database.readSnapshot((sql) => addNote(sql, 1)), { code: '25006' });
});

test('an error never contains the address', async () => {
  const addresses = ['postgresql://someone:hunter2@127.0.0.1:1/projects', 'postgresql://someone:hunter2@bad host/projects'];
  for (const address of addresses) {
    const database = openPgDatabase(address);
    await assert.rejects(database.write(countNotes), (error: Error) => {
      const everythingPrinted = `${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`;
      assert.match(error.message, /^The database cannot be reached \(.+\)\.$/);
      assert.doesNotMatch(everythingPrinted, /hunter2|someone|127\.0\.0\.1|bad host/);
      return true;
    });
    await database.close();
  }
});
