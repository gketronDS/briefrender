// The rows of a voice track. Each function takes an open transaction or view of the database.
import type { SqlRunner } from '../db/database.ts';
import type { ReadResult } from '../db/read-before-saving.ts';
import { isUuid } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import { insertObjects } from './insert-version.ts';
import type { KeptClip } from './paid-clip-rows.ts';
import type { PreparedVoice } from './prepare-voice.ts';
import { projectNotFound, staleVoice } from './refusals.ts';

export interface VoicePlace {
  projectId: string;
  // The version the voice was recorded for. It need not be the newest.
  versionId: string;
  // The id of the track that the caller's folder started from, or null when it held none. A
  // number would not do: after a backup is restored, another track can have it.
  replaces: string | null;
}

export interface FoundVoicePlace {
  versionNumber: number;
  // The number that the new track gets.
  trackNumber: number;
}

interface VoicePlaceRow {
  versionNumber: number | null;
  // Both null when the project has no voice yet.
  newestNumber: number | null;
  newestId: string | null;
  hasReplaced: boolean;
}

// Where a voice goes, or why it cannot be recorded now. Read before the transaction, another
// voice can still come first: ask again under the project lock.
export async function findVoicePlace(sql: SqlRunner, principal: Principal, place: VoicePlace): Promise<ReadResult<FoundVoicePlace>> {
  const { projectId, versionId, replaces } = place;
  if (!isUuid(projectId)) {
    return { status: 'refused', refusal: projectNotFound() };
  }
  // The outer joins keep a project whose version or voice was not found, to tell those apart.
  const [row] = await sql.query<VoicePlaceRow>(
    `SELECT version.number AS "versionNumber", newest.number AS "newestNumber", newest.id AS "newestId", EXISTS (
       SELECT FROM voice_tracks AS track
       WHERE track.workspace_id = project.workspace_id AND track.project_id = project.id AND track.id = $4
     ) AS "hasReplaced"
     FROM projects AS project
     LEFT JOIN project_versions AS version
       ON version.workspace_id = project.workspace_id AND version.project_id = project.id AND version.id = $3
     LEFT JOIN LATERAL (
       SELECT track.number, track.id FROM voice_tracks AS track
       WHERE track.workspace_id = project.workspace_id AND track.project_id = project.id
       ORDER BY track.number DESC LIMIT 1
     ) AS newest ON true
     WHERE project.workspace_id = $1 AND project.id = $2`,
    [principal.workspaceId, projectId, uuidOrNull(versionId), uuidOrNull(replaces)],
  );
  if (row === undefined) {
    return { status: 'refused', refusal: projectNotFound() };
  }
  const { versionNumber, newestNumber, newestId, hasReplaced } = row;
  if (versionNumber === null) {
    const message = 'The voice was not saved: this project has no version with the id your copy started from.';
    return { status: 'refused', refusal: { code: 'version_not_found', message } };
  }
  if (newestId !== replaces) {
    const newest = newestNumber === null || newestId === null ? null : { number: newestNumber, id: newestId };
    return { status: 'refused', refusal: staleVoice(newest, replaces === null || hasReplaced) };
  }
  return { status: 'found', found: { versionNumber, trackNumber: (newestNumber ?? 0) + 1 } };
}

// A malformed id is one that no row has.
function uuidOrNull(id: string | null): string | null {
  return id !== null && isUuid(id) ? id : null;
}

// Each file that any track of the project uses, under the path it has there.
export function readFilesOfTracks(sql: SqlRunner, principal: Principal, projectId: string): Promise<KeptClip[]> {
  return sql.query<KeptClip>(
    `SELECT DISTINCT path, object_sha256 AS sha256 FROM voice_files
     WHERE workspace_id = $1 AND project_id = $2 ORDER BY path, sha256`,
    [principal.workspaceId, projectId],
  );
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
