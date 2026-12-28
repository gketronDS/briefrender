// The only file that imports the `pg` driver.
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { ConnectionLostError, StatementRefusedError } from './database.ts';
import type { Database, SqlRunner } from './database.ts';

const CONNECT_LIMIT_MS = 5_000;
const STATEMENT_LIMIT_MS = 30_000; // PostgreSQL stops the statement and says so.
const ANSWER_LIMIT_MS = 35_000; // The driver stops waiting: the server no longer answers at all.
// How long one save may wait for another, and how long a program may stand still inside a
// transaction. PostgreSQL has no limit of its own, so a frozen program could block a project.
const LOCK_LIMIT_MS = 10_000;
const IDLE_IN_TRANSACTION_LIMIT_MS = 60_000;
// Two writers that blocked each other would do it again if the loser came back at once: it could
// lock its first row before the winner has woken up. The pause is random so that two losers do
// not come back together.
const SHORTEST_PAUSE_MS = 20;
const LONGEST_PAUSE_MS = 70;
// How a write is kept apart from others, and how often it may run. With the project lock, writers
// wait for each other and conflicts are rare. At SERIALIZABLE the one that waited always fails
// and starts again, so it needs more tries.
const WRITE_SETTINGS = {
  project_lock: { begin: 'BEGIN ISOLATION LEVEL READ COMMITTED', maxRuns: 3 },
  serializable: { begin: 'BEGIN ISOLATION LEVEL SERIALIZABLE', maxRuns: 20 },
};
// Each program that opens the database has a pool of its own, and together they must stay below
// PostgreSQL's own limit. A save that waits for a locked project holds a connection meanwhile.
const DEFAULT_POOL_SIZE = 10;
const NO_PASSWORD = 'no password';
const CONNECT_HINTS: Record<string, string> = {
  '3D000': ': there is no database with this name; create it with createdb',
  '28P01': ': the password was not accepted',
  '28000': ': the user was not accepted',
  [NO_PASSWORD]: ': the server asks for one, and the address holds none',
  ECONNREFUSED: ': nothing answers there; is PostgreSQL running?',
  ENOTFOUND: ': there is no computer with this name',
  ERR_INVALID_URL: ': the address is not a valid one',
};
const CONFLICT_CODES = ['40001', '40P01']; // serialization failure, deadlock

type Work<T> = (sql: SqlRunner) => Promise<T>;

export interface DatabaseOptions {
  // How many transactions can be open at once; more wait for a free connection.
  poolSize?: number;
  lockMs?: number;
  idleInTransactionMs?: number;
  // The operations rely on the project lock, and are correct with it alone. The other setting is
  // there to compare the two; nothing may come to depend on it.
  isolation?: keyof typeof WRITE_SETTINGS;
}

// When the password is missing the driver gives up by itself, but leaves the connection open. The
// server ends it only a minute later, and until then the program could not end either.
class ClosingClient extends pg.Client {
  override connect(): Promise<pg.Client>;
  override connect(callback: (error: Error) => void): void;
  override connect(callback?: (error: Error) => void): Promise<pg.Client> | void {
    if (callback === undefined) {
      return super.connect();
    }
    super.connect((error: Error) => {
      if (isMissingPassword(error)) {
        void this.end();
      }
      callback(error);
    });
  }
}

export function openPgDatabase(url: string, options: DatabaseOptions = {}): Database {
  const writeSettings = WRITE_SETTINGS[options.isolation ?? 'project_lock'];
  const pool = new pg.Pool({
    Client: ClosingClient,
    connectionString: url,
    max: options.poolSize ?? DEFAULT_POOL_SIZE,
    connectionTimeoutMillis: CONNECT_LIMIT_MS,
    statement_timeout: STATEMENT_LIMIT_MS,
    query_timeout: ANSWER_LIMIT_MS,
    lock_timeout: options.lockMs ?? LOCK_LIMIT_MS,
    idle_in_transaction_session_timeout: options.idleInTransactionMs ?? IDLE_IN_TRANSACTION_LIMIT_MS,
  });
  // A waiting connection can be closed by the server. The pool replaces it, but without a
  // listener Node would end the program.
  pool.on('error', () => {});
  return {
    write: (work) => writeWithRetries(pool, writeSettings, work),
    readSnapshot: (work) => runTransaction(pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY', work),
    close: () => pool.end(),
  };
}

async function writeWithRetries<T>(pool: pg.Pool, settings: { begin: string; maxRuns: number }, work: Work<T>): Promise<T> {
  for (let run = 1; ; run += 1) {
    try {
      return await runTransaction(pool, settings.begin, work);
    } catch (error) {
      const isConflict = CONFLICT_CODES.includes(errorCode(error) ?? '');
      if (!isConflict || run === settings.maxRuns) {
        throw error;
      }
    }
    await sleep(SHORTEST_PAUSE_MS + Math.random() * (LONGEST_PAUSE_MS - SHORTEST_PAUSE_MS));
  }
}

async function runTransaction<T>(pool: pg.Pool, begin: string, work: Work<T>): Promise<T> {
  const client = await connect(pool);
  const connection = watchConnection(client);
  const sql: SqlRunner = {
    query: async <Row>(text: string, values: readonly unknown[] = []) => (await connection.send(text, values)).rows as Row[],
  };
  try {
    await connection.send(begin);
    const value = await work(sql);
    await connection.commit();
    connection.release();
    return value;
  } catch (error) {
    await connection.rollBack();
    throw error;
  }
}

// Follows one connection through one transaction, so that a loss is noticed wherever it happens
// and is reported with what was true at that moment: had COMMIT been sent or not?
function watchConnection(client: pg.PoolClient) {
  let commitWasSent = false;
  let loss: ConnectionLostError | null = null;
  const noteLoss = (): ConnectionLostError => {
    loss ??= new ConnectionLostError('The connection to the database was lost.', commitWasSent);
    return loss;
  };
  // The driver reports a connection that breaks between two statements as an event.
  client.on('error', noteLoss);

  const release = (): void => {
    client.off('error', noteLoss);
    client.release(loss !== null); // true: close this connection, do not use it again.
  };
  const send = async (text: string, values: readonly unknown[] = []): Promise<pg.QueryResult> => {
    if (loss !== null) {
      throw loss;
    }
    try {
      return await client.query(text, [...values]);
    } catch (error) {
      throw isRefusedStatement(error) ? safeCopyOf(error) : noteLoss();
    }
  };
  // After a failed statement PostgreSQL answers COMMIT with a rollback and no error. If `work`
  // swallowed that failure, the caller must still not be told that its rows were saved.
  const commit = async (): Promise<void> => {
    commitWasSent = true;
    const result = await send('COMMIT');
    if (result.command !== 'COMMIT') {
      throw new Error('A statement in this transaction had failed, so nothing was saved.');
    }
  };
  // PostgreSQL rolls back by itself when a connection is lost.
  const rollBack = async (): Promise<void> => {
    if (loss === null) {
      await send('ROLLBACK').catch(noteLoss);
    }
    release();
  };
  return { send, commit, rollBack, release };
}

// True when PostgreSQL answered and the connection still works. Any other failure means that no
// answer came, or that the server closed the connection: class 08, 57P (shutdown, terminated)
// and 25P03 (idle for too long inside a transaction).
function isRefusedStatement(error: unknown): error is pg.DatabaseError {
  const code = errorCode(error) ?? '';
  const closesConnection = code.startsWith('08') || code.startsWith('57P') || code === '25P03';
  return error instanceof pg.DatabaseError && !closesConnection;
}

// A new error, not the driver's with parts removed: a property that is added later stays out too.
function safeCopyOf(error: pg.DatabaseError): StatementRefusedError {
  const position = error.position === undefined ? null : Number(error.position);
  return new StatementRefusedError(error.code ?? 'XXXXX', error.constraint ?? null, position);
}

// The driver's own message can hold the host, the port and the user, so only the error's short
// code is passed on, with our own words for the ones a person can do something about. The
// original is not attached as a `cause`, because Node prints causes.
async function connect(pool: pg.Pool): Promise<pg.PoolClient> {
  try {
    return await pool.connect();
  } catch (error) {
    const code = errorCode(error) ?? (isMissingPassword(error) ? NO_PASSWORD : 'no answer');
    const hint = CONNECT_HINTS[code] ?? '';
    throw new ConnectionLostError(`The database cannot be reached (${code}${hint}).`, false);
  }
}

// The driver notices this itself and gives the error no code, only this message.
function isMissingPassword(error: unknown): boolean {
  return error instanceof Error && error.message.includes('client password must be a');
}

function errorCode(error: unknown): string | null {
  const code = error instanceof Error && 'code' in error ? error.code : null;
  return typeof code === 'string' ? code : null;
}
