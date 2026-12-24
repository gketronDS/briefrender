// An empty database for one test file, inside the throwaway cluster that `test:database` starts.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Database } from '../db/database.ts';
import { openPgDatabase } from '../db/pg-database.ts';

const run = promisify(execFile);

export interface TestDatabase {
  url: string;
  database: Database;
  drop(): Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const clusterUrl = process.env.BRIEFRENDER_TEST_DATABASE_URL;
  const programs = process.env.BRIEFRENDER_PG_BIN;
  if (clusterUrl === undefined || programs === undefined) {
    throw new Error('Run the database tests with `npm run test:database`.');
  }
  // CREATE DATABASE cannot run inside a transaction, so PostgreSQL's own small programs do it.
  const name = `test_${randomBytes(6).toString('hex')}`;
  await run(join(programs, 'createdb'), ['--maintenance-db', clusterUrl, name]);
  const url = clusterUrl.replace('/postgres?', `/${name}?`);
  const database = openPgDatabase(url);
  const drop = async (): Promise<void> => {
    await database.close();
    await run(join(programs, 'dropdb'), ['--force', '--maintenance-db', clusterUrl, name]);
  };
  return { url, database, drop };
}
