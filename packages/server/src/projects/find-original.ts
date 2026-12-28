// Whether a project keeps the PowerPoint file that one of its decks was read from. getOriginal
// answers for the newest deck only; a job folder can also hold an older deck, or a new one that
// is not saved yet.
import { isUuid } from '../db/run-mutation.ts';
import type { Principal, StoredObject } from '../ports.ts';
import { ORIGINAL_MEDIA_TYPE } from './original-file.ts';
import type { ProjectServices } from './project-services.ts';
import { normalizedId } from './version-ref.ts';

export interface KeptFile {
  // The name it had when it was first kept.
  fileName: string;
  object: StoredObject;
}

interface KeptFileRow {
  fileName: string;
  key: string;
  // A bigint, which the driver gives as text.
  sizeBytes: string;
}

// `sha256` is the hash the deck names. Null when the project does not keep that file, or when
// there is no such project.
export async function findOriginal(services: ProjectServices, principal: Principal, input: { projectId: string; sha256: string }): Promise<KeptFile | null> {
  const projectId = normalizedId(input.projectId);
  const { sha256 } = input;
  if (!isUuid(projectId)) {
    return null;
  }
  const [row] = await services.database.readSnapshot((sql) => sql.query<KeptFileRow>(
    `SELECT original.file_name AS "fileName", object.object_key AS key, object.size_bytes AS "sizeBytes"
     FROM project_originals AS original
     JOIN objects AS object ON object.workspace_id = original.workspace_id AND object.sha256 = original.object_sha256
     WHERE original.workspace_id = $1 AND original.project_id = $2 AND original.object_sha256 = $3`,
    [principal.workspaceId, projectId, sha256],
  ));
  if (row === undefined) {
    return null;
  }
  const { fileName, key } = row;
  return { fileName, object: { key, sha256, sizeBytes: Number(row.sizeBytes), mediaType: ORIGINAL_MEDIA_TYPE } };
}
