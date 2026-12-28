// Opens a saved project: its texts, and where each file of its deck, its voice and its paid clips
// is stored. The caller copies the files with ObjectStore.getFile, which checks every hash.
import type { SqlRunner } from '../db/database.ts';
import type { Principal, StoredObject } from '../ports.ts';
import { readNewestPaidClips } from './paid-clip-rows.ts';
import type { ProjectServices } from './project-services.ts';
import type { ProjectRefusal } from './refusals.ts';
import { readSavedVersion } from './saved-version.ts';
import { filesBeside } from './stored-path.ts';
import { normalizedId } from './version-ref.ts';
import type { VersionRef } from './version-ref.ts';

export interface OpenedFile {
  path: string;
  object: StoredObject;
}

export interface OpenedVoice {
  // What a later recordVoiceTrack says it replaces.
  id: string;
  // For showing.
  number: number;
  // voice.json, byte for byte. Scenes whose text changed since are still in it.
  voiceText: string;
  files: OpenedFile[];
}

export interface OpenedProject {
  name: string;
  version: VersionRef;
  headVersion: number;
  // Whether the PowerPoint file that the newest version's deck was read from is kept. It is not among `files`: see getOriginal.
  hasOriginal: boolean;
  deckText: string;
  planText: string | null;
  files: OpenedFile[];
  // The newest voice track recorded for this version or an earlier one; null when there is none.
  voice: OpenedVoice | null;
  // Every paid clip of the project and the record beside it, the newest file of each path, whichever
  // version is opened. A path that `voice` uses is left out: there the file of the voice counts.
  paidClips: OpenedFile[];
  // Paths of paid clips whose newest file is in neither list, because a file of `voice` takes its
  // place and has other contents. The caller names them to the person.
  hiddenClips: string[];
}

export type OpenResult = { status: 'opened'; project: OpenedProject } | { status: 'refused'; refusal: ProjectRefusal };

export interface FileRow {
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
    const voice = await readVoiceOfVersion(sql, principal, projectId, number);
    const newestClips = (await readNewestPaidClips(sql, principal, projectId)).map(openedFile);
    const { paidClips, hiddenClips } = clipsBesideVoice(newestClips, voice?.files ?? []);
    const version: VersionRef = { projectId, versionNumber: number, versionId: id };
    return { status: 'opened', project: { name: projectName, version, headVersion, hasOriginal, deckText, planText, files, voice, paidClips, hiddenClips } };
  });
}

function clipsBesideVoice(newestClips: OpenedFile[], voiceFiles: OpenedFile[]): Pick<OpenedProject, 'paidClips' | 'hiddenClips'> {
  const paidClips = filesBeside(newestClips, voiceFiles.map((file) => file.path));
  const openedContents = new Set([...voiceFiles, ...paidClips].map(({ object }) => object.sha256));
  const hidden = newestClips.filter(({ object }) => !openedContents.has(object.sha256));
  return { paidClips, hiddenClips: hidden.map((clip) => clip.path) };
}

async function readDeckFiles(sql: SqlRunner, principal: Principal, projectId: string, deckSha256: string): Promise<OpenedFile[]> {
  const rows = await sql.query<FileRow>(
    `SELECT file.path, object.object_key AS key, object.sha256, object.size_bytes, object.media_type
     FROM deck_files AS file
     JOIN objects AS object ON object.workspace_id = file.workspace_id AND object.sha256 = file.object_sha256
     WHERE file.workspace_id = $1 AND file.project_id = $2 AND file.deck_sha256 = $3
     ORDER BY file.path`,
    [principal.workspaceId, projectId, deckSha256],
  );
  return rows.map(openedFile);
}

// The newest track recorded for this version or an earlier one. For the newest version that is the
// newest track. An older version does not get a later voice, which was made for other words:
// recorded again from there, it would hide that later voice without anyone being told.
async function readVoiceOfVersion(sql: SqlRunner, principal: Principal, projectId: string, versionNumber: number): Promise<OpenedVoice | null> {
  const [track] = await sql.query<VoiceTrackRow>(
    `SELECT id, number, body::text AS "voiceText" FROM voice_tracks
     WHERE workspace_id = $1 AND project_id = $2 AND version_number <= $3 ORDER BY number DESC LIMIT 1`,
    [principal.workspaceId, projectId, versionNumber],
  );
  return track === undefined ? null : withVoiceFiles(sql, principal, projectId, track);
}

export type VoiceTrackRow = Omit<OpenedVoice, 'files'>;

export async function withVoiceFiles(sql: SqlRunner, principal: Principal, projectId: string, track: VoiceTrackRow): Promise<OpenedVoice> {
  const rows = await sql.query<FileRow>(
    `SELECT file.path, object.object_key AS key, object.sha256, object.size_bytes, object.media_type
     FROM voice_files AS file
     JOIN objects AS object ON object.workspace_id = file.workspace_id AND object.sha256 = file.object_sha256
     WHERE file.workspace_id = $1 AND file.project_id = $2 AND file.voice_number = $3
     ORDER BY file.path`,
    [principal.workspaceId, projectId, track.number],
  );
  return { ...track, files: rows.map(openedFile) };
}

export function openedFile({ path, key, sha256, size_bytes: sizeBytes, media_type: mediaType }: FileRow): OpenedFile {
  return { path, object: { key, sha256, sizeBytes: Number(sizeBytes), mediaType } };
}
