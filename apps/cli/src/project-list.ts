// The lines of `project list`: every project, or every version of one.
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { Principal } from '../../../packages/server/src/ports.ts';
import { listProjects, listVersions } from '../../../packages/server/src/projects/list-projects.ts';
import type { ProjectSummary, VersionSummary } from '../../../packages/server/src/projects/list-projects.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';

const LISTED_PROJECTS = 100;
const SHOWN_PATHS = 5;

// The project that changed last comes first.
export async function listLines(services: ProjectServices, principal: Principal, limit = LISTED_PROJECTS): Promise<string[]> {
  const projects = await listProjects(services, principal, { limit, offset: 0 });
  if (projects.length === 0) {
    return ['There are no saved projects yet.'];
  }
  const next = await listProjects(services, principal, { limit: 1, offset: limit });
  const more = next.length === 0 ? [] : [`Only the ${limit} projects that changed last are listed.`];
  return [...projects.map(projectLine), ...more];
}

function projectLine(project: ProjectSummary): string {
  const { id, name, headVersion, updatedAt, sceneCount, totalSeconds, hasOriginal } = project;
  const size = sceneCount === null || totalSeconds === null ? 'no plan yet' : `${sceneCount} scenes, ${totalSeconds.toFixed(1)} s`;
  const facts = [`version ${headVersion}`, timeText(updatedAt), size, ...(hasOriginal ? ['original kept'] : [])];
  return `${id}  ${facts.join(', ')}  ${quoted(name)}`;
}

// Null when there is no such project.
export async function versionLines(services: ProjectServices, principal: Principal, projectId: string): Promise<string[] | null> {
  const versions = await listVersions(services, principal, projectId);
  return versions.length === 0 ? null : versions.map(versionLine);
}

function versionLine({ number, createdAt, reason, changedPaths }: VersionSummary): string {
  const shownPaths = changedPaths.slice(0, SHOWN_PATHS).map((path) => quoted(path)).join(', ');
  const hiddenCount = changedPaths.length - SHOWN_PATHS;
  const changes = hiddenCount > 0 ? `${shownPaths} and ${hiddenCount} more` : shownPaths;
  return `version ${number}  ${timeText(createdAt)}  ${reason}${changes === '' ? '' : `: ${changes}`}`;
}

// To the minute, such as 2026-01-02 03:04 UTC.
function timeText(time: Date): string {
  return `${time.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}
