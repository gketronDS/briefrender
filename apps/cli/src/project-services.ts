// From two settings to the services that the operations on saved projects need. Only code for
// saved projects may import this file, because it loads the database driver.
import { randomUUID } from 'node:crypto';
import { opendir } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Database } from '../../../packages/server/src/db/database.ts';
import { migrate, readMigrations, schemaState } from '../../../packages/server/src/db/migrate.ts';
import { openPgDatabase } from '../../../packages/server/src/db/pg-database.ts';
import { openFolderObjectStore } from '../../../packages/server/src/objects/folder-object-store.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { fileSystemError } from './plan-files.ts';
import { refusalForError, refused } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';
import { noticingSilence } from './silent-database.ts';

const DATABASE_SETTING = 'BRIEFRENDER_DATABASE_URL';
const OBJECTS_SETTING = 'BRIEFRENDER_OBJECTS_FOLDER';
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../../packages/server/migrations', import.meta.url));
const clock = { now: () => new Date() };

// Their values are private: no message shows them, and no file of a job folder holds them.
export interface ProjectSettings {
  databaseUrl: string;
  objectsFolder: string;
}

export function readProjectSettings(env: Record<string, string | undefined>): ProjectSettings {
  return { databaseUrl: env[DATABASE_SETTING]?.trim() ?? '', objectsFolder: env[OBJECTS_SETTING]?.trim() ?? '' };
}

export type ConnectedProjects = { status: 'connected'; services: ProjectServices; close(): Promise<void> };

// Long enough that a computer that is only busy says nothing.
const SILENCE_MS = 5_000;

export interface ConnectOptions {
  // Tests use it to lose an answer of the database.
  wrapDatabase?: (database: Database) => Database;
  // Called once when the database has not answered for a while. Nothing here prints.
  sayWaiting?: () => void;
  silenceMs?: number;
}

// Refuses a database whose tables are older or newer than this code expects.
export async function connectProjects(settings: ProjectSettings, options: ConnectOptions = {}): Promise<ConnectedProjects | Refused> {
  const problem = databaseSettingProblem(settings) ?? objectsSettingProblem(settings) ?? (await objectsFolderProblem(settings));
  if (problem !== null) {
    return problem;
  }
  const opened = openDatabase(settings.databaseUrl, options);
  const refusal = await schemaProblem(opened);
  if (refusal !== null) {
    await opened.close();
    return refusal;
  }
  const database = options.wrapDatabase?.(opened) ?? opened;
  const services: ProjectServices = { database, objects: openFolderObjectStore(settings.objectsFolder), clock, ids: { newId: randomUUID } };
  return { status: 'connected', services, close: () => opened.close() };
}

// Makes the tables that are missing. No other command does it on its way. It stores no files, so
// it does not ask for the objects folder.
export async function migrateProjects(
  settings: Pick<ProjectSettings, 'databaseUrl'>, options: ConnectOptions = {},
): Promise<{ status: 'migrated'; applied: string[] } | Refused> {
  const problem = databaseSettingProblem(settings);
  if (problem !== null) {
    return problem;
  }
  const database = openDatabase(settings.databaseUrl, options);
  try {
    const result = await migrate(database, await readMigrations(MIGRATIONS_FOLDER), clock);
    return 'problem' in result ? refused('database_not_migrated', result.problem) : { status: 'migrated', applied: result.applied };
  } catch (error) {
    return refusalForError(error);
  } finally {
    await database.close();
  }
}

function openDatabase(url: string, { sayWaiting, silenceMs = SILENCE_MS }: ConnectOptions): Database {
  const database = openPgDatabase(url);
  return sayWaiting === undefined ? database : noticingSilence(database, sayWaiting, silenceMs);
}

function databaseSettingProblem({ databaseUrl }: Pick<ProjectSettings, 'databaseUrl'>): Refused | null {
  if (databaseUrl === '') {
    return refused('setting_missing', `${DATABASE_SETTING} is not set; it is the address of your PostgreSQL database. See docs/saved-projects.md.`);
  }
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    return refused('setting_invalid', `${DATABASE_SETTING} must start with postgresql://. See docs/saved-projects.md.`);
  }
  return null;
}

function objectsSettingProblem({ objectsFolder }: Pick<ProjectSettings, 'objectsFolder'>): Refused | null {
  if (objectsFolder === '') {
    return refused('setting_missing', `${OBJECTS_SETTING} is not set; it is the folder for the pictures of saved projects. See docs/saved-projects.md.`);
  }
  if (!isAbsolute(objectsFolder)) {
    return refused('setting_invalid', `${OBJECTS_SETTING} must be a full path that starts with /. See docs/saved-projects.md.`);
  }
  return null;
}

// Looked at first, because a failure to read or store one file cannot name the setting.
async function objectsFolderProblem({ objectsFolder }: Pick<ProjectSettings, 'objectsFolder'>): Promise<Refused | null> {
  try {
    const folder = await opendir(objectsFolder);
    await folder.close();
    return null;
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    // It is made when the first file is stored.
    return fileError.code === 'ENOENT'
      ? null
      : refused('setting_invalid', `${OBJECTS_SETTING} names a place that cannot be used as a folder (${fileError.code}). See docs/saved-projects.md.`);
  }
}

async function schemaProblem(database: Database): Promise<Refused | null> {
  try {
    const state = await schemaState(database, await readMigrations(MIGRATIONS_FOLDER));
    switch (state.status) {
      case 'current':
        return null;
      case 'behind':
        return refused('database_not_migrated', 'The database does not have the tables this version of Briefrender needs. Run: npm run cli -- project migrate');
      case 'ahead':
        return refused('database_too_new', 'This database was made by a newer Briefrender.');
      case 'edited':
        return refused('database_not_migrated', `Migration ${state.name} was changed after it was applied to this database; restore the original file.`);
    }
  } catch (error) {
    return refusalForError(error);
  }
}
