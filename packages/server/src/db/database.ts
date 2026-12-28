// What the rest of the server package knows about the database. This does not hide PostgreSQL:
// the operations rely on its locks and constraints. It keeps the driver in one file
// (pg-database.ts) and gives tests a place to make a reply go missing.

export interface SqlRunner {
  // Values travel beside the statement as $1, $2 ... and are never joined into its text.
  // Read a json column as `column::text`: the driver would otherwise parse it, and the stored
  // text must come back exactly.
  query<Row>(text: string, values?: readonly unknown[]): Promise<Row[]>;
}

export interface Database {
  // One transaction: everything `work` wrote is kept, or nothing is. When two transactions
  // block each other PostgreSQL ends one, and `work` is then run again from the start. So `work`
  // does database work only: ids, times and uploads are made before it.
  write<T>(work: (sql: SqlRunner) => Promise<T>): Promise<T>;
  // One unchanging view of the database, for reading only.
  readSnapshot<T>(work: (sql: SqlRunner) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// The database could not be reached, or stopped answering. `commitWasSent` says whether the
// changes may have been saved all the same: once COMMIT is on its way, only a later look at the
// database can tell. The message never holds the address.
export class ConnectionLostError extends Error {
  readonly commitWasSent: boolean;

  constructor(message: string, commitWasSent: boolean) {
    super(message);
    this.name = 'ConnectionLostError';
    this.commitWasSent = commitWasSent;
  }
}

// PostgreSQL answered, and refused the statement. Its own message, DETAIL, HINT and CONTEXT can
// all repeat what is in a row, and Node prints every property of an error. So nothing that the
// server wrote is kept except its short code and two things that come from our own SQL.
export class StatementRefusedError extends Error {
  readonly code: string;
  // The rule that was broken, by the name it has in the migrations.
  readonly constraint: string | null;
  // Where in the statement's text the problem is, counted from 1.
  readonly position: number | null;

  constructor(code: string, constraint: string | null, position: number | null) {
    super(`The database refused a statement: ${sentenceFor(code)} (${code})`);
    this.name = 'StatementRefusedError';
    this.code = code;
    this.constraint = constraint;
    this.position = position;
  }
}

// The first two characters of a code are its class.
function sentenceFor(code: string): string {
  switch (code.slice(0, 2)) {
    case '22': return 'a value has a form that cannot be stored';
    case '23': return 'a row breaks a rule of its table';
    case '25': return 'this transaction does not allow it';
    case '40': return 'another change got in the way';
    case '42': return 'it does not fit the tables of this database';
    case '53': return 'the database has run out of space, memory or connections';
    case '55': return 'something it needs is in use';
    case '57': return 'it took too long or was stopped';
    case 'P0': return 'a rule in the migrations does not allow it';
    default: return 'it gave no reason that is safe to show';
  }
}

// The database is there but could not do it now: too busy, or another change was in the way. The
// same request can work a minute later.
export function isTemporary(error: unknown): boolean {
  return error instanceof StatementRefusedError && (['55P03', '57014', '40001', '40P01'].includes(error.code) || error.code.startsWith('53'));
}

// PostgreSQL's code for a statement that waited too long for a lock another transaction holds.
export function isLockTimeout(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === '55P03';
}
