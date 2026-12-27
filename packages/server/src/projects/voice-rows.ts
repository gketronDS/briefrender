// The rows of a voice track. Each function takes an open transaction or view of the database.
import type { SqlRunner } from '../db/database.ts';
import type { ReadResult } from '../db/read-before-saving.ts';
import { isUuid } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import { insertObjects } from './insert-version.ts';
import type { PreparedVoice } from './prepare-voice.ts';
import { projectNotFound, staleVoice } from './refusals.ts';

export interface VoicePlace {
  projectId: string;
  // The version the voice was recorded for. It need not be the newest.
  versionId: string;
  // The track that the caller's folder started from, or null when it held none.
  replacesNumber: number | null;
}

// The number of the version a voice is for, or why it cannot be recorded now. Read before the
// transaction, another voice can still come first: ask again under the project lock.
export async function findVoicePlace(sql: SqlRunner, principal: Principal, place: VoicePlace): Promise<ReadResult<{ versionNumber: number }>> {
  const { projectId, versionId, replacesNumber } = place;
  if (!isUuid(projectId)) {
    return { status: 'refused', refusal: projectNotFound() };
  }
  // The outer join keeps a project whose version was not found, so that the two can be told apart.
  const [row] = await sql.query<{ versionNumber: number | null; newestVoice: number | null }>(
    `SELECT version.number AS "versionNumber", (
       SELECT max(track.number) FROM voice_tracks AS track
       WHERE track.workspace_id = project.workspace_id AND track.project_id = project.id
     ) AS "newestVoice"
     FROM projects AS project
     LEFT JOIN project_versions AS version
       ON version.workspace_id = project.workspace_id AND version.project_id = project.id AND version.id = $3
     WHERE project.workspace_id = $1 AND project.id = $2`,
    [principal.workspaceId, projectId, isUuid(versionId) ? versionId : null],
  );
  if (row === undefined) {
    return { status: 'refused', refusal: projectNotFound() };
  }
  const { versionNumber, newestVoice } = row;
  if (versionNumber === null) {
    const message = 'The voice was not saved: this project has no version with the id your copy started from.';
    return { status: 'refused', refusal: { code: 'version_not_found', message } };
  }
  if (newestVoice !== replacesNumber) {
    return { status: 'refused', refusal: staleVoice(newestVoice, replacesNumber) };
  }
  return { status: 'found', found: { versionNumber } };
}

export async function insertVoiceTrack(
  sql: SqlRunner, principal: Principal, row: { projectId: string; number: number; id: string; versionNumber: number; prepared: PreparedVoice; createdAt: Date },
): Promise<void> {
  const { projectId, number, id, versionNumber, prepared, createdAt } = row;
  const { voiceText, voiceSha256, files } = prepared;
  await sql.query(
    `INSERT INTO voice_tracks (workspace_id, project_id, number, id, version_number, body, body_sha256, actor, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [principal.workspaceId, projectId, number, id, versionNumber, voiceText, voiceSha256, principal.actor, createdAt],
  );
  await insertObjects(sql, principal, files, createdAt);
  await sql.query(
    `INSERT INTO voice_files (workspace_id, project_id, voice_number, path, object_sha256)
     SELECT $1, $2, $3, file.path, file.sha256 FROM unnest($4::text[], $5::text[]) AS file (path, sha256)`,
    [principal.workspaceId, projectId, number, files.map((file) => file.path), files.map((file) => file.sha256)],
  );
}
