// The only file that imports the `pg` driver.
import pg from 'pg';
import type { Database, SqlRunner } from './database.ts';

const CONNECT_LIMIT_MS = 5_000;
const STATEMENT_LIMIT_MS = 30_000;

type Work<T> = (sql: SqlRunner) => Promise<T>;

export function openPgDatabase(url: string): Database {
  const pool = new pg.Pool({
    connectionString: url,
    connectionTimeoutMillis: CONNECT_LIMIT_MS,
    statement_timeout: STATEMENT_LIMIT_MS,
  });
  // A waiting connection can be closed by the server. The pool replaces it, but without a
  // listener Node would end the program.
  pool.on('error', () => {});
  return {
    write: (work) => runTransaction(pool, 'BEGIN ISOLATION LEVEL READ COMMITTED', work),
    readSnapshot: (work) => runTransaction(pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY', work),
    close: () => pool.end(),
  };
}

async function runTransaction<T>(pool: pg.Pool, begin: string, work: Work<T>): Promise<T> {
  const client = await connect(pool);
  const sql: SqlRunner = {
    query: async <Row>(text: string, values: readonly unknown[] = []) => (await client.query(text, [...values])).rows as Row[],
  };
  try {
    await client.query(begin);
    const value = await work(sql);
    await client.query('COMMIT');
    client.release();
    return value;
  } catch (error) {
    await rollBack(client);
    throw error;
  }
}

// Returns the connection to the pool, or throws it away if it cannot be made clean again.
async function rollBack(client: pg.PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
    client.release();
  } catch {
    client.release(true);
  }
}

// The driver's own message can hold the host, the port and the user, so only the error's short
// code is passed on. The original is not attached as a `cause`, because Node prints causes.
async function connect(pool: pg.Pool): Promise<pg.PoolClient> {
  try {
    return await pool.connect();
  } catch (error) {
    throw new Error(`The database cannot be reached (${errorCode(error) ?? 'no answer'}).`);
  }
}

function errorCode(error: unknown): string | null {
  const code = error instanceof Error && 'code' in error ? error.code : null;
  return typeof code === 'string' ? code : null;
}
