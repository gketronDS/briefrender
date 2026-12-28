// The PowerPoint file that a deck was read from. It is not part of the job folder, so the person
// names it.
import { basename } from 'node:path';
import type { Principal } from '../../../packages/server/src/ports.ts';
import { keepOriginal } from '../../../packages/server/src/projects/keep-original.ts';
import type { OriginalFile } from '../../../packages/server/src/projects/original-file.ts';
import { storeMissingFiles } from '../../../packages/server/src/projects/project-services.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { readLocalFile } from './project-folder.ts';
import { folderProblem, reportOutcome } from './project-outcome.ts';
import type { NotKnown } from './project-outcome.ts';
import { refusalForError } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';
import { readLink } from './project-status.ts';

export async function readOriginal(path: string): Promise<OriginalFile | Refused> {
  const fileName = basename(path);
  const file = await readLocalFile(path, fileName);
  return 'status' in file ? file : { ...file, fileName };
}

// Adds the original to the project that the folder belongs to. It makes no new version and writes
// nothing into the folder, so it takes no plan lock. Adding the same file again is harmless.
export async function addOriginal(
  services: ProjectServices, principal: Principal, input: { folder: string; originalPath: string },
): Promise<{ status: 'kept'; fileName: string } | Refused | NotKnown> {
  const linked = (await folderProblem(input.folder)) ?? (await readLink(input.folder));
  if (linked.status === 'refused') {
    return linked;
  }
  const original = await readOriginal(input.originalPath);
  if ('status' in original) {
    return original;
  }
  try {
    const outcome = reportOutcome(await keepOriginal(services, principal, { projectId: linked.link.projectId, original }));
    if (outcome.status !== 'committed') {
      return outcome;
    }
    // A repeated request copies nothing, and the stored file may have gone missing since.
    if (outcome.replayed) {
      await storeMissingFiles(services, principal, [original]);
    }
    return { status: 'kept', fileName: original.fileName };
  } catch (error) {
    return refusalForError(error);
  }
}
