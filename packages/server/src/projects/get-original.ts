// Copies a project's uploaded PowerPoint file out of the object store, for download.
import type { SqlRunner } from '../db/database.ts';
import type { Principal, StoredObject } from '../ports.ts';
import { ORIGINAL_MEDIA_TYPE } from './original-file.ts';
import type { ProjectServices } from './project-services.ts';
import type { ProjectRefusal } from './refusals.ts';
import { readSavedVersion } from './saved-version.ts';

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
  const result = await services.database.readSnapshot((sql) => findOriginal(sql, principal, input.projectId));
  if (result.status === 'refused') {
    return result;
  }
  const { fileName, sha256, key } = result.row;
  const object: StoredObject = { key, sha256, sizeBytes: Number(result.row.sizeBytes), mediaType: ORIGINAL_MEDIA_TYPE };
  await services.objects.getFile(object, input.destinationPath);
  return { status: 'copied', original: { fileName, sha256, sizeBytes: object.sizeBytes, mediaType: object.mediaType } };
}

// A project keeps more than one original when a later deck was read from another file. The one
// of the newest deck is meant; when that was never kept, the one that was kept last.
async function findOriginal(sql: SqlRunner, principal: Principal, projectId: string): Promise<FoundOriginal> {
  const newest = await readSavedVersion(sql, principal, projectId, null);
  if (newest.status === 'refused') {
    return newest;
  }
  const originals = await sql.query<OriginalRow>(
    `SELECT original.file_name AS "fileName", object.sha256, object.object_key AS key, object.size_bytes AS "sizeBytes"
     FROM project_originals AS original
     JOIN objects AS object ON object.workspace_id = original.workspace_id AND object.sha256 = original.object_sha256
     WHERE original.workspace_id = $1 AND original.project_id = $2
     ORDER BY original.created_at DESC, original.object_sha256`,
    [principal.workspaceId, projectId],
  );
  if (originals.length === 0) {
    return { status: 'refused', refusal: { code: 'original_not_found', message: 'The original PowerPoint file of this project is not kept.' } };
  }
  const { source } = JSON.parse(newest.found.deckText) as { source: Record<string, unknown> };
  const ofNewestDeck = originals.find((original) => original.sha256 === source.sha256);
  return { status: 'found', row: ofNewestDeck ?? originals[0] };
}
