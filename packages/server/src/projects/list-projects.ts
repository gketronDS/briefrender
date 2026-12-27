// The projects of a workspace, and the versions of one project, without their texts.
import { isUuid } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import type { ProjectServices } from './project-services.ts';

export interface ProjectSummary {
  id: string;
  name: string;
  headVersion: number;
  updatedAt: Date;
  // Of the newest version's plan; null when it has no plan yet.
  sceneCount: number | null;
  totalSeconds: number | null;
  // Whether the uploaded PowerPoint file is kept.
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

const LARGEST_PAGE = 100;

// PostgreSQL stores the escapes \u0000 and half of a character pair (such as \ud800), but its json
// operators refuse a whole document that holds one, and one such plan would hide every project.
// So the plan is read from a copy without them. First each escaped backslash goes, so that the
// \u that is left is always the start of an escape. The ? keeps the copy valid JSON, and cannot
// turn another key into one that is read here.
const READABLE_PLAN = String.raw`replace(replace(version.plan_body::text, '\\', '?'), '\u', '?')::json`;

// The project that was changed last comes first. A page has 1 to 100 projects; another limit is
// moved to the nearest of these.
export function listProjects(services: ProjectServices, principal: Principal, page: { limit: number; offset: number }): Promise<ProjectSummary[]> {
  const limit = Math.min(wholeNumberFrom(1, page.limit), LARGEST_PAGE);
  const offset = wholeNumberFrom(0, page.offset);
  // The page is chosen first, so that only its own plans are read.
  return services.database.readSnapshot((sql) => sql.query<ProjectSummary>(
    `WITH page AS MATERIALIZED (
       SELECT workspace_id, id, name, head_version, updated_at FROM projects
       WHERE workspace_id = $1 ORDER BY updated_at DESC, id LIMIT $2 OFFSET $3
     )
     SELECT page.id, page.name, page.head_version AS "headVersion", page.updated_at AS "updatedAt",
       json_array_length(plan.body -> 'scenes') AS "sceneCount",
       (plan.body ->> 'total_duration')::float8 AS "totalSeconds",
       EXISTS (
         SELECT 1 FROM project_originals AS original
         WHERE original.workspace_id = page.workspace_id AND original.project_id = page.id
       ) AS "hasOriginal"
     FROM page
     JOIN project_versions AS version
       ON version.workspace_id = page.workspace_id AND version.project_id = page.id AND version.number = page.head_version
     CROSS JOIN LATERAL (SELECT ${READABLE_PLAN} AS body) AS plan
     ORDER BY page.updated_at DESC, page.id`,
    [principal.workspaceId, limit, offset],
  ));
}

// In order, from version 1. Every project has a version, so an empty list means that there is no
// such project in this workspace.
export async function listVersions(services: ProjectServices, principal: Principal, projectId: string): Promise<VersionSummary[]> {
  if (!isUuid(projectId)) {
    return [];
  }
  return services.database.readSnapshot((sql) => sql.query<VersionSummary>(
    `SELECT number, id, reason, changed_paths AS "changedPaths", actor, created_at AS "createdAt"
     FROM project_versions WHERE workspace_id = $1 AND project_id = $2 ORDER BY number`,
    [principal.workspaceId, projectId],
  ));
}

function wholeNumberFrom(smallest: number, value: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(smallest, Math.trunc(value)), Number.MAX_SAFE_INTEGER) : smallest;
}
