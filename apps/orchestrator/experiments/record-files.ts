// Saves run records and reads them back. A record is written once: a correction or a person's
// review goes into a file of its own that names the run, so that nobody can polish a result later.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RunRecordSchema } from './run-record.ts';
import type { RunRecord } from './run-record.ts';

const RECORD_FILE = 'record.json';
const FINGERPRINT_FILE = 'record.sha256';

export type RecordReading = { status: 'read'; record: RunRecord } | { status: 'refused'; message: string };

export async function saveRunRecord(resultsFolder: string, record: RunRecord): Promise<string> {
  const content = `${JSON.stringify(RunRecordSchema.parse(record), null, 2)}\n`;
  const folder = join(resultsFolder, record.run_id);
  await mkdir(folder, { recursive: true });
  // 'wx' fails when the file is there already.
  await writeFile(join(folder, RECORD_FILE), content, { flag: 'wx' });
  await writeFile(join(folder, FINGERPRINT_FILE), `${sha256Of(content)}\n`, { flag: 'wx' });
  return folder;
}

// The fingerprint finds a change made by accident or in passing. Somebody who also rewrites the
// fingerprint is not stopped by it.
export async function readRunRecord(folder: string): Promise<RecordReading> {
  let content;
  let fingerprint;
  try {
    content = await readFile(join(folder, RECORD_FILE), 'utf8');
    fingerprint = await readFile(join(folder, FINGERPRINT_FILE), 'utf8');
  } catch {
    return { status: 'refused', message: `there is no complete run record in ${folder}` };
  }
  if (sha256Of(content) !== fingerprint.trim()) {
    return { status: 'refused', message: `the record in ${folder} was changed after it was written` };
  }
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return { status: 'refused', message: `the record in ${folder} is not JSON` };
  }
  const parsed = RunRecordSchema.safeParse(value);
  if (!parsed.success) {
    return { status: 'refused', message: `the record in ${folder} is not valid: ${parsed.error.issues[0]?.message ?? 'unknown problem'}` };
  }
  return { status: 'read', record: parsed.data };
}

function sha256Of(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}
