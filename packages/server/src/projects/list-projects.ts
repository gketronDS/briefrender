// The projects of a workspace, and the versions of one project, without their texts.
import { isUuid } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import { JOIN_NEWEST_DECK_AND_ORIGINAL } from './original-rows.ts';
import type { ProjectServices } from './project-services.ts';
import { normalizedId } from './version-ref.ts';

export interface ProjectSummary {
  id: string;
  name: string;
  headVersion: number;
  updatedAt: Date;
  // Of the newest version's plan; null when it has no plan yet.
  sceneCount: number | null;
  totalSeconds: number | null;
  // Whether the PowerPoint file that the newest version's deck was read from is kept.
  hasOriginal: boolean;
}

export interface VersionSummary {
  number: number;
  id: string;
  reason: string;
  changedPaths: string[];
  actor: string;
  createdAt: Date;
}

// Which part of a list is asked for. A page has 1 to 100 rows; another limit is moved to the
// nearest of these.
export interface Page {
  limit: number;
  // How many rows come before the page.
  offset: number;
}

const LARGEST_PAGE = 100;

// PostgreSQL stores the escapes \u0000 and half of a character pair (such as \ud800), but its json
// operators refuse a whole document that holds one, and one such plan would hide every project.
// So the plan is read from a copy without them. First each escaped backslash goes, so that the
// \u that is left is always the start of an escape. The ? keeps the copy valid JSON, and cannot
// turn another key into one that is read here.
const READABLE_PLAN = String.raw`replace(replace(newest.plan_body::text, '\\', '?'), '\u', '?')::json`;

// The project that was changed last comes first.
export function listProjects(services: ProjectServices, principal: Principal, page: Page): Promise<ProjectSummary[]> {
  const { limit, offset } = usablePage(page);
  // The page is chosen first, so that only its own plans are read. OFFSET 0 skips nothing, but it
  // keeps PostgreSQL from copying the expression into both places that use it, which would read
  // each plan twice.
  return services.database.readSnapshot((sql) => sql.query<ProjectSummary>(
    `WITH page AS MATERIALIZED (
       SELECT workspace_id, id, name, head_version, updated_at FROM projects
       WHERE workspace_id = $1 ORDER BY updated_at DESC, id LIMIT $2 OFFSET $3
     )
     SELECT project.id, project.name, project.head_version AS "headVersion", project.updated_at AS "updatedAt",
       json_array_length(plan.body -> 'scenes') AS "sceneCount",
       (plan.body ->> 'total_duration')::float8 AS "totalSeconds",
       original.object_sha256 IS NOT NULL AS "hasOriginal"
     FROM page AS project
     ${JOIN_NEWEST_DECK_AND_ORIGINAL}
     CROSS JOIN LATERAL (SELECT ${READABLE_PLAN} AS body OFFSET 0) AS plan
     ORDER BY project.updated_at DESC, project.id`,
    [principal.workspaceId, limit, offset],
  ));
}

// The newest version comes first. Every project has a version, so an empty first page means that
// there is no such project in this workspace.
export async function listVersions(services: ProjectServices, principal: Principal, givenProjectId: string, page: Page): Promise<VersionSummary[]> {
  const projectId = normalizedId(givenProjectId);
  if (!isUuid(projectId)) {
    return [];
  }
  const { limit, offset } = usablePage(page);
  return services.database.readSnapshot((sql) => sql.query<VersionSummary>(
    `SELECT number, id, reason, changed_paths AS "changedPaths", actor, created_at AS "createdAt"
     FROM project_versions WHERE workspace_id = $1 AND project_id = $2
     ORDER BY number DESC LIMIT $3 OFFSET $4`,
    [principal.workspaceId, projectId, limit, offset],
  ));
}

function usablePage({ limit, offset }: Page): Page {
  return { limit: Math.min(wholeNumberFrom(1, limit), LARGEST_PAGE), offset: wholeNumberFrom(0, offset) };
}

function wholeNumberFrom(smallest: number, value: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(smallest, Math.trunc(value)), Number.MAX_SAFE_INTEGER) : smallest;
}
