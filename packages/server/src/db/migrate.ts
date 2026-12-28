// Applies the numbered SQL files in packages/server/migrations, each once and in order.
// The README there has the rules for writing one.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Clock } from '../ports.ts';
import { ConnectionLostError, StatementRefusedError, isLockTimeout } from './database.ts';
import type { Database, SqlRunner } from './database.ts';
import { findTransactionCommand } from './transaction-commands.ts';

export interface Migration {
  number: number;
  // The file name, for example `0001_saved_projects.sql`.
  name: string;
  sql: string;
  sha256: string;
}

export type SchemaState =
  | { status: 'current' }
  | { status: 'behind'; missing: string[] }
  // Newer code than this has added more migrations than this code can work with.
  | { status: 'ahead' }
  // A file was changed after it was applied.
  | { status: 'edited'; name: string };

// While a new version of the server is put in place, the old one runs for a while on a database
// that the new one has already changed. The README's rules for migrations keep that safe for one
// migration, and for no more.
const MIGRATIONS_AHEAD_ALLOWED = 1;
const FILE_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;
// Any fixed number works; every run of the migrations must ask for the same one.
export const MIGRATION_LOCK = 7_205_001;

export async function readMigrations(folder: string): Promise<Migration[]> {
  const fileNames = (await readdir(folder)).filter((name) => name.endsWith('.sql')).sort();
  return Promise.all(fileNames.map(async (name, index) => {
    const number = index + 1;
    const expectedStart = String(number).padStart(4, '0');
    if (FILE_NAME.exec(name)?.[1] !== expectedStart) {
      throw new Error(`Migration file ${name} is out of place: the next name must start with ${expectedStart}_ and use only a-z, 0-9 and _.`);
    }
    const sql = await readFile(join(folder, name), 'utf8');
    const command = findTransactionCommand(sql);
    if (command !== null) {
      throw new Error(`Migration file ${name} holds the command ${command}; each file already runs in a transaction of its own, so remove it.`);
    }
    return { number, name, sql, sha256: createHash('sha256').update(sql, 'utf8').digest('hex') };
  }));
}

export function schemaState(database: Database, migrations: readonly Migration[]): Promise<SchemaState> {
  return database.readSnapshot((sql) => compareWithApplied(sql, migrations));
}

export async function migrate(database: Database, migrations: readonly Migration[], clock: Clock): Promise<{ applied: string[] } | { problem: string }> {
  const [{ server_encoding: encoding }] = await database.readSnapshot((sql) => sql.query<{ server_encoding: string }>('SHOW server_encoding'));
  if (encoding !== 'UTF8') {
    return { problem: `The database must use the UTF-8 encoding, but it uses ${encoding}.` };
  }
  const applied: string[] = [];
  for (const migration of migrations) {
    const state = await applyIfMissing(database, migrations, migration, clock.now());
    if ('problem' in state) {
      return state;
    }
    if (state.wasApplied) {
      applied.push(migration.name);
    }
  }
  return { applied };
}

// One file, one transaction. The lock is held until the transaction ends, so a second run waits
// here and then sees, in its own check, that the file is no longer missing.
async function applyIfMissing(
  database: Database, migrations: readonly Migration[], migration: Migration, appliedAt: Date,
): Promise<{ wasApplied: boolean } | { problem: string }> {
  try {
    return await database.write(async (sql) => {
      await sql.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
      const state = await compareWithApplied(sql, migrations);
      if (state.status === 'ahead') {
        return { problem: 'This database was made by a newer Briefrender.' };
      }
      if (state.status === 'edited') {
        return { problem: `Migration ${state.name} was changed after it was applied to this database; restore the original file.` };
      }
      if (state.status === 'current' || !state.missing.includes(migration.name)) {
        return { wasApplied: false };
      }
      await sql.query('CREATE TABLE IF NOT EXISTS schema_migrations (number integer PRIMARY KEY, name text NOT NULL, sha256 text NOT NULL, applied_at timestamptz NOT NULL)');
      await sql.query(migration.sql);
      await sql.query('INSERT INTO schema_migrations (number, name, sha256, applied_at) VALUES ($1, $2, $3, $4)', [migration.number, migration.name, migration.sha256, appliedAt]);
      return { wasApplied: true };
    });
  } catch (error) {
    if (error instanceof ConnectionLostError) {
      throw error;
    }
    if (isLockTimeout(error)) {
      return { problem: `Migration ${migration.name} was not applied: another program is still using the database. Try again.` };
    }
    const reason = error instanceof Error ? error.message : String(error);
    return { problem: `Migration ${migration.name} failed and was not applied: ${reason}.${placeOf(error, migration)}` };
  }
}

// PostgreSQL's message would name the problem, but it can repeat row contents; its place in the
// file is safe to show. Some errors, such as a broken constraint, have no place.
function placeOf(error: unknown, migration: Migration): string {
  if (!(error instanceof StatementRefusedError) || error.position === null) {
    return '';
  }
  // PostgreSQL counts whole characters, as spreading the text does; `slice` alone would not.
  const line = [...migration.sql].slice(0, error.position - 1).join('').split('\n').length;
  return ` The problem is on line ${line}.`;
}

async function compareWithApplied(sql: SqlRunner, migrations: readonly Migration[]): Promise<SchemaState> {
  const [{ exists }] = await sql.query<{ exists: boolean }>("SELECT to_regclass('schema_migrations') IS NOT NULL AS exists");
  const applied = exists ? await sql.query<{ number: number; sha256: string }>('SELECT number, sha256 FROM schema_migrations') : [];
  if (applied.some((row) => row.number > migrations.length + MIGRATIONS_AHEAD_ALLOWED)) {
    return { status: 'ahead' };
  }
  const appliedHashes = new Map(applied.map((row) => [row.number, row.sha256]));
  const edited = migrations.find(({ number, sha256 }) => appliedHashes.has(number) && appliedHashes.get(number) !== sha256);
  if (edited !== undefined) {
    return { status: 'edited', name: edited.name };
  }
  const missing = migrations.filter(({ number }) => !appliedHashes.has(number)).map(({ name }) => name);
  return missing.length === 0 ? { status: 'current' } : { status: 'behind', missing };
}
