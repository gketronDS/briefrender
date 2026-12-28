import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { inspect } from 'node:util';
import { ConnectionLostError, StatementRefusedError, isLockTimeout } from '../src/db/database.ts';
import type { Database, SqlRunner } from '../src/db/database.ts';
import { openPgDatabase } from '../src/db/pg-database.ts';
import { startServerAskingForPassword } from '../src/testing/server-asking-for-password.ts';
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

test('a swallowed SQL error is not reported as saved', async () => {
  const attempt = testDatabase.database.write(async (sql) => {
    await addNote(sql, 1);
    await addNote(sql, 1).catch(() => {});
  });
  await assert.rejects(attempt, /nothing was saved/);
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
  const addresses = [
    'postgresql://someone:hunter2@127.0.0.1:1/projects',
    // Malformed: Node's own error for these holds the whole address in a property.
    'postgresql://someone:hunter2@bad host/projects',
    'postgresql://someone:hunter2@127.0.0.1:not-a-port/projects',
    'postgresql://someone:hunter2%zz@127.0.0.1:1/projects',
  ];
  for (const address of addresses) {
    const database = openPgDatabase(address);
    await assert.rejects(database.write(countNotes), (error) => {
      assert.ok(error instanceof ConnectionLostError);
      assert.equal(error.commitWasSent, false);
      assert.equal(error.cause, undefined);
      const everythingPrinted = inspect(error, { depth: null, showHidden: true });
      assert.match(error.message, /^The database cannot be reached \(.+\)\.$/);
      assert.doesNotMatch(everythingPrinted, /hunter2|someone|127\.0\.0\.1|bad host/);
      return true;
    });
    await database.close();
  }
});

test('a person is told what to do about a server that is off or a database that was never made', async () => {
  const cases = [
    ['postgresql://127.0.0.1:1/projects', 'The database cannot be reached (ECONNREFUSED: nothing answers there; is PostgreSQL running?).'],
    [testDatabase.url.replace(/\/test_[0-9a-f]+/, '/never_made'), 'The database cannot be reached (3D000: there is no database with this name; create it with createdb).'],
  ] as const;
  for (const [address, message] of cases) {
    const database = openPgDatabase(address);
    await assert.rejects(database.readSnapshot(countNotes), { message });
    await database.close();
  }
});

test('a forgotten password is called that, and its connection is closed', { timeout: 10_000 }, async () => {
  const server = await startServerAskingForPassword();
  for (const url of [server.url, server.url.replace('nobody@', 'nobody:@')]) {
    const database = openPgDatabase(url);
    const message = 'The database cannot be reached (no password: the server asks for one, and the address holds none).';
    await assert.rejects(database.readSnapshot(async () => {}), { name: 'ConnectionLostError', message });
    await database.close();
  }
  // Waits until every connection is closed.
  await server.stop();
});

test('a deadlock is retried', async () => {
  const { database } = testDatabase;
  await database.write(async (sql) => {
    await addNote(sql, 1);
    await addNote(sql, 2);
  });
  let runs = 0;
  let writersHoldingOneRow = 0;
  let releaseWriters = (): void => {};
  const bothHoldOneRow = new Promise<void>((resolve) => { releaseWriters = resolve; });
  let reportFinished = (): void => {};
  const oneFinished = new Promise<void>((resolve) => { reportFinished = resolve; });
  // Each writer waits until the other holds its first row, so the first attempts must collide.
  // PostgreSQL ends one of them. That one runs again only after the other has finished, so this
  // test does not depend on time; the next test looks at the pause that `write` makes itself.
  const updateBoth = (firstId: number, secondId: number) => database.write(async (sql) => {
    runs += 1;
    if (runs > 2) {
      await oneFinished;
    }
    await sql.query('UPDATE notes SET body = body || $1 WHERE id = $2', ['+', firstId]);
    writersHoldingOneRow += 1;
    if (writersHoldingOneRow === 2) {
      releaseWriters();
    }
    await bothHoldOneRow;
    await sql.query('UPDATE notes SET body = body || $1 WHERE id = $2', ['+', secondId]);
  });
  await Promise.all([updateBoth(1, 2).then(reportFinished), updateBoth(2, 1).then(reportFinished)]);
  assert.equal(runs, 3);
  const bodies = await database.readSnapshot((sql) => sql.query('SELECT body FROM notes ORDER BY id'));
  assert.deepEqual(bodies, [{ body: 'text++' }, { body: 'text++' }]);
});

test('a conflict that never ends is reported after 3 runs, with a pause before each new one', async () => {
  const startedAt: number[] = [];
  const attempt = testDatabase.database.write(async (sql) => {
    startedAt.push(performance.now());
    await sql.query("DO $$ BEGIN RAISE EXCEPTION 'conflict' USING ERRCODE = '40001'; END $$");
  });
  await assert.rejects(attempt, { code: '40001' });
  assert.equal(startedAt.length, 3);
  // A timer may fire a moment early, so this asks for a little less than the shortest pause.
  assert.ok(startedAt[1] - startedAt[0] > 18 && startedAt[2] - startedAt[1] > 18, `runs started at ${startedAt.join(', ')}`);
});

test('a connection ended before COMMIT says so', async () => {
  const { database } = testDatabase;
  const attempt = database.write(async (sql) => {
    await addNote(sql, 1);
    const [{ pid }] = await sql.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await database.write((other) => other.query('SELECT pg_terminate_backend($1)', [pid]));
    await countNotes(sql);
  });
  await assert.rejects(attempt, (error) => error instanceof ConnectionLostError && !error.commitWasSent);
  assert.equal(await savedNotes(), 0);
});

test('a connection ended during COMMIT says that COMMIT was sent', async () => {
  // A deferred trigger runs inside COMMIT; this one ends its own connection there.
  const attempt = testDatabase.database.write(async (sql) => {
    await sql.query('CREATE TABLE cut_off (id integer)');
    await sql.query('CREATE FUNCTION end_connection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); RETURN NULL; END $$');
    await sql.query('CREATE CONSTRAINT TRIGGER cut AFTER INSERT ON cut_off DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION end_connection()');
    await sql.query('INSERT INTO cut_off VALUES (1)');
  });
  await assert.rejects(attempt, (error) => error instanceof ConnectionLostError && error.commitWasSent);
  assert.equal(await savedNotes(), 0); // The pool goes on with a new connection.
});

test('an error holds nothing of what is in the row', async () => {
  const marker = 'private-words';
  const { database } = testDatabase;
  await database.write(async (sql) => {
    await sql.query("CREATE TABLE rules (id text PRIMARY KEY, owner text REFERENCES rules, size integer CHECK (size < 9), body json, at uuid)");
    await sql.query('INSERT INTO rules (id) VALUES ($1)', [marker]);
    await sql.query(`CREATE FUNCTION refuse_row() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'no %', NEW.id USING DETAIL = NEW.id, HINT = NEW.id; END $$`);
    await sql.query('CREATE TRIGGER refuse BEFORE UPDATE ON rules FOR EACH ROW EXECUTE FUNCTION refuse_row()');
  });
  // The code PostgreSQL gives, the statement, and its values.
  const refusedStatements: [string, string, unknown[]][] = [
    ['23505', 'INSERT INTO rules (id) VALUES ($1)', [marker]],
    ['23503', "INSERT INTO rules (id, owner) VALUES ('a', $1)", [`${marker}-2`]],
    ['23514', 'INSERT INTO rules (id, size) VALUES ($1, 9)', [`${marker}-3`]],
    ['23502', 'INSERT INTO rules (id, body) VALUES (NULL, to_json($1::text))', [marker]],
    ['22P02', "INSERT INTO rules (id, body) VALUES ('b', $1)", [`{"private": "${marker}" oops`]],
    ['22P02', "INSERT INTO rules (id, at) VALUES ('c', $1)", [marker]],
    ['22021', 'INSERT INTO rules (id) VALUES ($1)', [`${marker}\0`]],
    ['P0001', 'UPDATE rules SET size = 1 WHERE id = $1', [marker]],
    ['42703', `SELECT "${marker}" FROM rules`, []],
  ];
  for (const [code, statement, values] of refusedStatements) {
    await assert.rejects(database.write((sql) => sql.query(statement, values)), (error) => {
      assert.ok(error instanceof StatementRefusedError);
      assert.equal(error.code, code);
      assert.match(error.message, /^The database refused a statement: [A-Za-z ,]+ \([0-9A-Z]{5}\)$/);
      assert.doesNotMatch(inspect(error, { depth: null, showHidden: true }), /private/);
      return true;
    });
  }
});

test('waiting for another transaction ends', async () => {
  const impatient = openPgDatabase(testDatabase.url, { lockMs: 100 });
  try {
    await testDatabase.database.write(async (sql) => {
      await addNote(sql, 1);
      const waiting = impatient.write((other) => other.query('LOCK TABLE notes'));
      await assert.rejects(waiting, isLockTimeout);
    });
  } finally {
    await impatient.close();
  }
});

test('a transaction that stands still is ended', async () => {
  const strict = openPgDatabase(testDatabase.url, { idleInTransactionMs: 100 });
  const attempt = strict.write(async (sql) => {
    await addNote(sql, 1);
    await sleep(400);
  });
  await assert.rejects(attempt, (error) => error instanceof ConnectionLostError && !error.commitWasSent);
  assert.equal(await savedNotes(), 0);
  await strict.close();
});

// How many connections are used when `count` transactions want one at the same moment.
async function connectionsUsed(database: Database, count: number): Promise<number> {
  const pids = await Promise.all(Array.from({ length: count }, () => database.write(async (sql) => {
    const [{ pid }] = await sql.query<{ pid: number }>('SELECT pg_backend_pid() AS pid, pg_sleep(0.05)');
    return pid;
  })));
  return new Set(pids).size;
}

test('at most 10 connections are open at once, or as many as asked for', async () => {
  const small = openPgDatabase(testDatabase.url, { poolSize: 2 });
  try {
    assert.equal(await connectionsUsed(testDatabase.database, 12), 10);
    assert.equal(await connectionsUsed(small, 12), 2);
  } finally {
    await small.close();
  }
});

test('both limits are set without being asked for', async () => {
  const limits = await testDatabase.database.readSnapshot((sql) => sql.query(
    "SELECT current_setting('lock_timeout') AS lock, current_setting('idle_in_transaction_session_timeout') AS idle"));
  assert.deepEqual(limits, [{ lock: '10s', idle: '1min' }]);
});

test('a write is READ COMMITTED unless SERIALIZABLE is asked for', async () => {
  const isolationOf = async (database: Database) => {
    const [row] = await database.write((sql) => sql.query<{ level: string }>("SELECT current_setting('transaction_isolation') AS level"));
    return row.level;
  };
  const serializable = openPgDatabase(testDatabase.url, { isolation: 'serializable' });
  try {
    assert.equal(await isolationOf(testDatabase.database), 'read committed');
    assert.equal(await isolationOf(serializable), 'serializable');
  } finally {
    await serializable.close();
  }
});
