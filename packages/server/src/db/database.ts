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

// PostgreSQL's code for a statement that waited too long for a lock another transaction holds.
export function isLockTimeout(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === '55P03';
}
