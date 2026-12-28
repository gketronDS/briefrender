// Reads one saved version of a project, with its deck and plan as the exact texts that were saved.
import type { SqlRunner } from '../db/database.ts';
import { isUuid } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import { JOIN_NEWEST_DECK_AND_ORIGINAL } from './original-rows.ts';
import { projectNotFound } from './refusals.ts';
import type { ProjectRefusal } from './refusals.ts';

export interface SavedVersion {
  projectName: string;
  // The number of the project's newest version.
  headVersion: number;
  // Whether the file that the newest version's deck was read from is kept, whichever version this is.
  hasOriginal: boolean;
  number: number;
  id: string;
  deckText: string;
  deckSha256: string;
  planText: string | null;
  planSha256: string | null;
}

export type SavedVersionResult = { status: 'found'; found: SavedVersion } | { status: 'refused'; refusal: ProjectRefusal };

// The largest number PostgreSQL's integer type holds; it refuses a larger one with an error.
const LARGEST_INTEGER = 2_147_483_647;

// `number` is null for the newest version.
export async function readSavedVersion(sql: SqlRunner, principal: Principal, projectId: string, number: number | null): Promise<SavedVersionResult> {
  if (!isUuid(projectId)) {
    return { status: 'refused', refusal: projectNotFound() };
  }
  const isUsableNumber = number === null || (Number.isInteger(number) && number >= 1 && number <= LARGEST_INTEGER);
  // The outer join keeps a project whose version was not found, so that the two can be told apart.
  const [row] = await sql.query<SavedVersion | (Omit<SavedVersion, 'id'> & { id: null })>(
    `SELECT project.name AS "projectName", project.head_version AS "headVersion", version.number, version.id,
       deck.body::text AS "deckText", version.deck_sha256 AS "deckSha256",
       version.plan_body::text AS "planText", version.plan_sha256 AS "planSha256",
       original.object_sha256 IS NOT NULL AS "hasOriginal"
     FROM projects AS project
     ${JOIN_NEWEST_DECK_AND_ORIGINAL}
     LEFT JOIN project_versions AS version
       ON version.workspace_id = project.workspace_id AND version.project_id = project.id
       AND version.number = COALESCE($3, project.head_version)
     LEFT JOIN decks AS deck
       ON deck.workspace_id = project.workspace_id AND deck.project_id = project.id AND deck.sha256 = version.deck_sha256
     WHERE project.workspace_id = $1 AND project.id = $2`,
    [principal.workspaceId, projectId, isUsableNumber ? number : 0],
  );
  if (row === undefined) {
    return { status: 'refused', refusal: projectNotFound() };
  }
  if (row.id === null) {
    return { status: 'refused', refusal: { code: 'version_not_found', message: `This project has no version ${number}.` } };
  }
  return { status: 'found', found: row };
}
