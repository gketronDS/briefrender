// Goes through all stored files in small steps, and starts again a day after it has reached the
// last one. Where it is, is not kept: a worker that starts begins with the first file.
import type { ProjectServices } from '../projects/project-services.ts';
import { checkStoredFiles } from './check-stored-files.ts';
import type { FileCheckLimits, FilePlace, FileProblem } from './check-stored-files.ts';
import type { UpkeepTask } from './run-upkeep.ts';

const LIMITS: FileCheckLimits = { maxFiles: 100, maxBytes: 200_000_000 };
const BETWEEN_STEPS_MS = 60_000;
const BETWEEN_ROUNDS_MS = 24 * 60 * 60_000;
// When the storage itself is away, every file has a problem, and naming them all helps nobody.
const MIN_FILES_TO_BLAME_STORAGE = 5;

export function fileCheckTask(services: Pick<ProjectServices, 'database' | 'objects'>, log: (line: string) => void, limits = LIMITS): UpkeepTask {
  let place: FilePlace | null = null;
  return {
    name: 'The check of stored files',
    step: async (stop) => {
      const { problems, checkedFiles, next } = await checkStoredFiles(services, place, { ...limits, stop });
      place = next;
      if (problems.length === checkedFiles && checkedFiles >= MIN_FILES_TO_BLAME_STORAGE) {
        log(`All ${checkedFiles} stored files that were just checked have a problem. Look first whether the storage is there.`);
      } else {
        problems.forEach((problem) => log(problemLine(problem)));
      }
      return { waitMs: next === null ? BETWEEN_ROUNDS_MS : BETWEEN_STEPS_MS };
    },
  };
}

function problemLine({ kind, sha256, projectIds }: FileProblem): string {
  const users = projectIds.length === 0 ? 'no project uses it' : `used by ${projectIds.join(', ')}`;
  return `Stored file ${sha256} is ${kind} (${users}).`;
}
