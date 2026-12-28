// Reads stored files again and compares them with their hashes. A disk or a storage service can
// lose or change a file without telling anyone. Found early, the file can still be put back from
// a backup; found when the project is opened, the good copies may have expired.
import { ObjectStoreError } from '../ports.ts';
import type { ObjectStore, StoredObject } from '../ports.ts';
import type { ProjectServices } from '../projects/project-services.ts';
import { findProjectsUsingFile } from './file-uses.ts';

// Files are checked in the order of their primary key. A place is the last file that was checked.
export interface FilePlace {
  workspaceId: string;
  sha256: string;
}

export interface FileCheckLimits {
  maxFiles: number;
  // No further file is begun once this many bytes were read. One large file may pass the limit.
  maxBytes: number;
  // Aborted when the program is ending: no further file is begun.
  stop?: AbortSignal;
}

export interface FileProblem extends FilePlace {
  // 'unreadable' means that the storage gave an error instead of an answer. When nearly every file
  // has a problem, suspect the storage first: a disk that is not connected makes them all 'missing'.
  kind: 'missing' | 'damaged' | 'unreadable';
  // Empty when the file is stored, but no project uses it.
  projectIds: string[];
}

export interface FileCheckReport {
  checkedFiles: number;
  checkedBytes: number;
  problems: FileProblem[];
  // Where the next call goes on. Null when the last file was reached: the next call starts again
  // from the beginning. Going round like this, the file that waited longest is always next.
  next: FilePlace | null;
}

type CheckServices = Pick<ProjectServices, 'database' | 'objects'>;

interface ObjectRow {
  workspaceId: string;
  key: string;
  sha256: string;
  // The driver gives a bigint as text.
  sizeBytes: string;
  mediaType: string;
}

// Looks at the files of every workspace, so it is for upkeep and never for a request from a
// person. It changes nothing, and does a limited amount, so that it can run beside other work.
export async function checkStoredFiles(services: CheckServices, after: FilePlace | null, limits: FileCheckLimits): Promise<FileCheckReport> {
  requirePositive(limits);
  const rows = await readObjectsAfter(services, after, limits.maxFiles);
  const report: FileCheckReport = { checkedFiles: 0, checkedBytes: 0, problems: [], next: null };
  for (const row of rows) {
    if (report.checkedBytes >= limits.maxBytes || limits.stop?.aborted) {
      return report;
    }
    const problem = await checkOne(services, row);
    if (problem !== null) {
      report.problems.push(problem);
    }
    report.checkedFiles += 1;
    report.checkedBytes += Number(row.sizeBytes);
    report.next = { workspaceId: row.workspaceId, sha256: row.sha256 };
  }
  const reachedTheEnd = rows.length < limits.maxFiles;
  return reachedTheEnd ? { ...report, next: null } : report;
}

// With a limit of 0 or less, a caller that goes on until `next` is null would never end.
function requirePositive({ maxFiles, maxBytes }: FileCheckLimits): void {
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || !(maxBytes > 0)) {
    throw new Error('A check of stored files needs limits above zero.');
  }
}

function readObjectsAfter({ database }: CheckServices, after: FilePlace | null, maxFiles: number): Promise<ObjectRow[]> {
  const start = after === null ? '' : 'WHERE (workspace_id, sha256) > ($2, $3)';
  const startValues = after === null ? [] : [after.workspaceId, after.sha256];
  return database.readSnapshot((sql) => sql.query<ObjectRow>(
    `SELECT workspace_id AS "workspaceId", object_key AS key, sha256, size_bytes AS "sizeBytes", media_type AS "mediaType"
     FROM objects ${start} ORDER BY workspace_id, sha256 LIMIT $1`,
    [maxFiles, ...startValues],
  ));
}

async function checkOne({ database, objects }: CheckServices, row: ObjectRow): Promise<FileProblem | null> {
  const { workspaceId, key, sha256, mediaType } = row;
  const object: StoredObject = { key, sha256, sizeBytes: Number(row.sizeBytes), mediaType };
  if ((await findProblem(objects, object)) === null) {
    return null;
  }
  // Asked only now, after the file was read. If its row is gone, the file was deleted on purpose
  // in the meantime, and nothing is wrong. Whoever deletes a file must delete its row first.
  const projectIds = await database.readSnapshot((sql) => findProjectsUsingFile(sql, workspaceId, sha256));
  if (projectIds === null) {
    return null;
  }
  // Read once more: the file may have been deleted and then saved again since the first look.
  const kind = await findProblem(objects, object);
  return kind === null ? null : { workspaceId, sha256, kind, projectIds };
}

async function findProblem(objects: ObjectStore, object: StoredObject): Promise<FileProblem['kind'] | null> {
  try {
    await objects.checkFile(object);
    return null;
  } catch (error) {
    if (!(error instanceof ObjectStoreError)) {
      throw error;
    }
    switch (error.code) {
      case 'object_missing': return 'missing';
      case 'object_damaged': return 'damaged';
      default: return 'unreadable';
    }
  }
}
