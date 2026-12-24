// Reads the numbered SQL files in packages/server/migrations.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface Migration {
  number: number;
  // The file name, for example `0001_saved_projects.sql`.
  name: string;
  sql: string;
  sha256: string;
}

const FILE_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

export async function readMigrations(folder: string): Promise<Migration[]> {
  const fileNames = (await readdir(folder)).filter((name) => name.endsWith('.sql')).sort();
  return Promise.all(fileNames.map(async (name, index) => {
    const number = index + 1;
    const expectedStart = String(number).padStart(4, '0');
    if (FILE_NAME.exec(name)?.[1] !== expectedStart) {
      throw new Error(`Migration file ${name} is out of place: the next name must start with ${expectedStart}_ and use only a-z, 0-9 and _.`);
    }
    const sql = await readFile(join(folder, name), 'utf8');
    return { number, name, sql, sha256: createHash('sha256').update(sql, 'utf8').digest('hex') };
  }));
}
