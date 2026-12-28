// Stops a write in the middle of its transaction, to see what somebody else can do meanwhile.
import type { Database, SqlRunner } from '../db/database.ts';

// Runs `meanwhile` inside each write, just before the statement that holds this text.
export function pausedBefore(database: Database, statementPart: string, meanwhile: (sql: SqlRunner) => Promise<void>): Database {
  const write: Database['write'] = (work) => database.write((sql) => work({
    query: async (text, values) => {
      if (text.includes(statementPart)) {
        await meanwhile(sql);
      }
      return sql.query(text, values);
    },
  }));
  return { ...database, write };
}
