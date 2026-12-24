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
  // One transaction: everything `work` wrote is kept, or nothing is.
  write<T>(work: (sql: SqlRunner) => Promise<T>): Promise<T>;
  // One unchanging view of the database, for reading only.
  readSnapshot<T>(work: (sql: SqlRunner) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
