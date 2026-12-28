// Copies the PowerPoint file that a project's newest deck was read from out of the object store,
// for download.
import type { SqlRunner } from '../db/database.ts';
import { isUuid } from '../db/run-mutation.ts';
import type { Principal, StoredObject } from '../ports.ts';
import { ORIGINAL_MEDIA_TYPE } from './original-file.ts';
import { JOIN_NEWEST_DECK_AND_ORIGINAL } from './original-rows.ts';
import type { ProjectServices } from './project-services.ts';
import { projectNotFound } from './refusals.ts';
import type { ProjectRefusal } from './refusals.ts';
import { normalizedId } from './version-ref.ts';

export interface OriginalDetails {
  fileName: string;
  sha256: string;
  sizeBytes: number;
  mediaType: string;
}

export type GetOriginalResult = { status: 'copied'; original: OriginalDetails } | { status: 'refused'; refusal: ProjectRefusal };

interface OriginalRow {
  fileName: string;
  sha256: string;
  key: string;
  // A bigint, which the driver gives as text.
  sizeBytes: string;
}

type FoundOriginal = { status: 'found'; row: OriginalRow } | { status: 'refused'; refusal: ProjectRefusal };

// Throws an ObjectStoreError when the stored file is missing or damaged; no file is left at
// destinationPath then.
export async function getOriginal(
  services: ProjectServices, principal: Principal, input: { projectId: string; destinationPath: string },
): Promise<GetOriginalResult> {
  const projectId = normalizedId(input.projectId);
  const result = await services.database.readSnapshot((sql) => findOriginal(sql, principal, projectId));
  if (result.status === 'refused') {
    return result;
  }
  const { fileName, sha256, key } = result.row;
  const object: StoredObject = { key, sha256, sizeBytes: Number(result.row.sizeBytes), mediaType: ORIGINAL_MEDIA_TYPE };
  await services.objects.getFile(object, input.destinationPath);
  return { status: 'copied', original: { fileName, sha256, sizeBytes: object.sizeBytes, mediaType: object.mediaType } };
}

async function findOriginal(sql: SqlRunner, principal: Principal, projectId: string): Promise<FoundOriginal> {
  if (!isUuid(projectId)) {
    return { status: 'refused', refusal: projectNotFound() };
  }
  const [row] = await sql.query<OriginalRow | (Omit<OriginalRow, 'sha256'> & { sha256: null })>(
    `SELECT original.file_name AS "fileName", object.sha256, object.object_key AS key, object.size_bytes AS "sizeBytes"
     FROM projects AS project
     ${JOIN_NEWEST_DECK_AND_ORIGINAL}
     LEFT JOIN objects AS object ON object.workspace_id = original.workspace_id AND object.sha256 = original.object_sha256
     WHERE project.workspace_id = $1 AND project.id = $2`,
    [principal.workspaceId, projectId],
  );
  if (row === undefined) {
    return { status: 'refused', refusal: projectNotFound() };
  }
  if (row.sha256 === null) {
    return { status: 'refused', refusal: { code: 'original_not_found', message: 'The original PowerPoint file of the newest version is not kept.' } };
  }
  return { status: 'found', row };
}
