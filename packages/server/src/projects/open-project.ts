// Opens a saved project: its texts, and where each file of its deck is stored. The caller copies
// the files with ObjectStore.getFile, which checks every hash.
import type { SqlRunner } from '../db/database.ts';
import type { Principal, StoredObject } from '../ports.ts';
import type { ProjectServices } from './project-services.ts';
import type { ProjectRefusal } from './refusals.ts';
import { readSavedVersion } from './saved-version.ts';
import { normalizedId } from './version-ref.ts';
import type { VersionRef } from './version-ref.ts';

export interface OpenedProject {
  name: string;
  version: VersionRef;
  headVersion: number;
  // Whether the PowerPoint file that the newest version's deck was read from is kept. It is not among `files`: see getOriginal.
  hasOriginal: boolean;
  deckText: string;
  planText: string | null;
  files: { path: string; object: StoredObject }[];
}

export type OpenResult = { status: 'opened'; project: OpenedProject } | { status: 'refused'; refusal: ProjectRefusal };

interface DeckFileRow {
  path: string;
  key: string;
  sha256: string;
  // The driver gives a bigint as text, because a JavaScript number cannot hold every one.
  size_bytes: string;
  media_type: string;
}

// Without a version number, the newest version. Throws a ConnectionLostError when the database
// cannot be reached.
export function openProject(services: ProjectServices, principal: Principal, input: { projectId: string; versionNumber?: number }): Promise<OpenResult> {
  const projectId = normalizedId(input.projectId);
  const { versionNumber } = input;
  return services.database.readSnapshot(async (sql) => {
    const result = await readSavedVersion(sql, principal, projectId, versionNumber ?? null);
    if (result.status === 'refused') {
      return result;
    }
    const { projectName, headVersion, hasOriginal, number, id, deckText, deckSha256, planText } = result.found;
    const files = await readDeckFiles(sql, principal, projectId, deckSha256);
    const version: VersionRef = { projectId, versionNumber: number, versionId: id };
    return { status: 'opened', project: { name: projectName, version, headVersion, hasOriginal, deckText, planText, files } };
  });
}

async function readDeckFiles(sql: SqlRunner, principal: Principal, projectId: string, deckSha256: string): Promise<OpenedProject['files']> {
  const rows = await sql.query<DeckFileRow>(
    `SELECT file.path, object.object_key AS key, object.sha256, object.size_bytes, object.media_type
     FROM deck_files AS file
     JOIN objects AS object ON object.workspace_id = file.workspace_id AND object.sha256 = file.object_sha256
     WHERE file.workspace_id = $1 AND file.project_id = $2 AND file.deck_sha256 = $3
     ORDER BY file.path`,
    [principal.workspaceId, projectId, deckSha256],
  );
  return rows.map(({ path, key, sha256, size_bytes: sizeBytes, media_type: mediaType }) => (
    { path, object: { key, sha256, sizeBytes: Number(sizeBytes), mediaType } }));
}
