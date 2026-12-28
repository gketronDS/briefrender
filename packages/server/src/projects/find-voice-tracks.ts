// What a project keeps of its voice, as a job folder needs it: the track the folder started from,
// the project's newest, and the paid clips. A folder that knows both tracks can tell whether its
// own voice changed, or somebody else's.
import type { SqlRunner } from '../db/database.ts';
import { isUuid } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import { openedFile, withVoiceFiles } from './open-project.ts';
import type { OpenedFile, OpenedVoice, VoiceTrackRow } from './open-project.ts';
import { readEveryKeptClip, readNewestPaidClips } from './paid-clip-rows.ts';
import type { KeptClip } from './paid-clip-rows.ts';
import type { ProjectServices } from './project-services.ts';
import { normalizedId } from './version-ref.ts';
import { readFilesOfTracks } from './voice-rows.ts';

export interface FoundVoiceTracks {
  // Null when the folder started from none, or from one that this project does not have: after a
  // backup is restored, a folder can be ahead of its project.
  startedFrom: OpenedVoice | null;
  // Null when the project has no voice, and for a project that does not exist.
  newest: OpenedVoice | null;
  // The newest file of each path. Unlike in openProject, one that a track uses is here too.
  paidClips: OpenedFile[];
  // Those and every earlier file. So a caller can tell an old clip from one the project never had.
  everKept: KeptClip[];
  // The files of every track, also of those between the two above, which nothing else here names.
  filesOfTracks: KeptClip[];
}

// `startedFrom` is the id of a track. Throws a ConnectionLostError when the database cannot be
// reached.
export function findVoiceTracks(
  services: ProjectServices, principal: Principal, input: { projectId: string; startedFrom: string | null },
): Promise<FoundVoiceTracks> {
  const projectId = normalizedId(input.projectId);
  const startedFromId = input.startedFrom === null ? null : normalizedId(input.startedFrom);
  return services.database.readSnapshot(async (sql) => {
    if (!isUuid(projectId)) {
      return { startedFrom: null, newest: null, paidClips: [], everKept: [], filesOfTracks: [] };
    }
    const newest = await readNewestTrack(sql, principal, projectId);
    const isNewest = newest !== null && newest.id === startedFromId;
    const startedFrom = isNewest ? newest : await readTrack(sql, principal, projectId, startedFromId);
    const paidClips = (await readNewestPaidClips(sql, principal, projectId)).map(openedFile);
    const everKept = await readEveryKeptClip(sql, principal, projectId);
    const filesOfTracks = await readFilesOfTracks(sql, principal, projectId);
    return { startedFrom, newest, paidClips, everKept, filesOfTracks };
  });
}

async function readNewestTrack(sql: SqlRunner, principal: Principal, projectId: string): Promise<OpenedVoice | null> {
  const [track] = await sql.query<VoiceTrackRow>(
    `SELECT id, number, body::text AS "voiceText" FROM voice_tracks
     WHERE workspace_id = $1 AND project_id = $2 ORDER BY number DESC LIMIT 1`,
    [principal.workspaceId, projectId],
  );
  return track === undefined ? null : withVoiceFiles(sql, principal, projectId, track);
}

async function readTrack(sql: SqlRunner, principal: Principal, projectId: string, id: string | null): Promise<OpenedVoice | null> {
  // PostgreSQL refuses a malformed id with an error; no track has one.
  if (id === null || !isUuid(id)) {
    return null;
  }
  const [track] = await sql.query<VoiceTrackRow>(
    `SELECT id, number, body::text AS "voiceText" FROM voice_tracks
     WHERE workspace_id = $1 AND project_id = $2 AND id = $3`,
    [principal.workspaceId, projectId, id],
  );
  return track === undefined ? null : withVoiceFiles(sql, principal, projectId, track);
}
