// Goes through all stored files in small steps, and starts again a day after it has reached the
// last one. Where it is, is not kept: a worker that starts begins with the first file.
import type { ProjectServices } from '../projects/project-services.ts';
import { checkStoredFiles } from './check-stored-files.ts';
import type { FileCheckLimits, FilePlace, FileProblem } from './check-stored-files.ts';
import type { UpkeepTask } from './run-upkeep.ts';

const LIMITS: FileCheckLimits = { maxFiles: 100, maxBytes: 200_000_000 };
const BETWEEN_STEPS_MS = 60_000;
const BETWEEN_ROUNDS_MS = 24 * 60 * 60_000;
// When the storage itself is away, every file has a problem.
const LOGGED_PROBLEMS = 5;

export function fileCheckTask(services: Pick<ProjectServices, 'database' | 'objects'>, log: (line: string) => void, limits = LIMITS): UpkeepTask {
  let place: FilePlace | null = null;
  return {
    name: 'The check of stored files',
    step: async () => {
      const { problems, next } = await checkStoredFiles(services, place, limits);
      place = next;
      for (const problem of problems.slice(0, LOGGED_PROBLEMS)) {
        log(problemLine(problem));
      }
      if (problems.length > LOGGED_PROBLEMS) {
        log(`${problems.length - LOGGED_PROBLEMS} more stored files have a problem. If it is nearly all of them, look at the storage first.`);
      }
      return { waitMs: next === null ? BETWEEN_ROUNDS_MS : BETWEEN_STEPS_MS };
    },
  };
}

function problemLine({ kind, sha256, projectIds }: FileProblem): string {
  const users = projectIds.length === 0 ? 'no project uses it' : `used by ${projectIds.join(', ')}`;
  return `Stored file ${sha256} is ${kind} (${users}).`;
}
