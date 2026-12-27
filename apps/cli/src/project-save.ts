// Saves what changed in a job folder as the next version of its project.
import type { Principal } from '../../../packages/server/src/ports.ts';
import type { PreparedVersion } from '../../../packages/server/src/projects/prepare-version.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { saveRequest, saveVersion } from '../../../packages/server/src/projects/save-version.ts';
import type { NextVersionRef } from '../../../packages/server/src/projects/version-ref.ts';
import { tryToLink } from './project-link.ts';
import type { ProjectLink } from './project-link.ts';
import { reportOutcome, withJobFolder } from './project-outcome.ts';
import type { NotKnown } from './project-outcome.ts';
import { refusalForError } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';
import { compareWithProject, readSettledLink, writeLink } from './project-status.ts';
import type { NotKept } from './unstored-files.ts';

export type SavedFolder =
  // `linkProblem` says why project.json could not be written, or is null. The version is saved
  // all the same.
  | { status: 'saved'; projectId: string; versionNumber: number; notKept: NotKept; linkProblem: string | null }
  // The folder is the same as the version it came from, so there was nothing to save.
  | { status: 'unchanged'; projectId: string; versionNumber: number; headVersion: number; notKept: NotKept };

// Changes no file but project.json, and that only when something was saved or is not known.
export async function saveFolder(services: ProjectServices, principal: Principal, folder: string): Promise<SavedFolder | Refused | NotKnown> {
  return withJobFolder(folder, async () => {
    try {
      return await saveLockedFolder(services, principal, folder);
    } catch (error) {
      return refusalForError(error);
    }
  });
}

async function saveLockedFolder(services: ProjectServices, principal: Principal, folder: string): Promise<SavedFolder | Refused | NotKnown> {
  const linked = await readSettledLink(services, principal, folder);
  if (linked.status !== 'linked') {
    return linked;
  }
  const { link, wasRecovered } = linked;
  const compared = await compareWithProject(services, principal, folder, link);
  if (compared.status === 'refused') {
    return compared;
  }
  const { projectId, versionNumber, headVersion, notKept, changed } = compared.state;
  if (changed.length === 0) {
    // After a lost answer the same command is typed again. It must say what it did save.
    return wasRecovered
      ? { status: 'saved', projectId, versionNumber, notKept, linkProblem: null }
      : { status: 'unchanged', projectId, versionNumber, headVersion, notKept };
  }
  const sent = await sendVersion(services, principal, folder, link, compared.prepared);
  if (sent.status !== 'committed') {
    return sent;
  }
  const { versionId } = sent.value;
  const problem = await tryToLink(folder, { projectId, versionNumber: sent.value.versionNumber, versionId, pending: null });
  return { status: 'saved', projectId, versionNumber: sent.value.versionNumber, notKept, linkProblem: problem };
}

// Notes the request in project.json before it is sent. When this program is stopped, or no answer
// comes, the next command can then find out whether it was saved.
async function sendVersion(
  services: ProjectServices, principal: Principal, folder: string, link: ProjectLink, prepared: PreparedVersion,
): Promise<{ status: 'committed'; value: NextVersionRef } | Refused | NotKnown> {
  const input = { projectId: link.projectId, expectedVersionId: link.versionId, prepared };
  const { mutationId } = saveRequest(principal, input);
  const problem = await writeLink(folder, { ...link, pending: { kind: 'version', mutationId } });
  if (problem !== null) {
    return problem;
  }
  const outcome = await save(services, principal, input);
  if (outcome.status === 'refused') {
    // Nothing was saved, so there is nothing to find out. Should this fail, the note stays, and
    // the next command settles it.
    await tryToLink(folder, link);
  }
  return outcome;
}

async function save(services: ProjectServices, principal: Principal, input: Parameters<typeof saveVersion>[2]) {
  try {
    return reportOutcome(await saveVersion(services, principal, input));
  } catch (error) {
    // A file that cannot be stored, or a statement that was refused: nothing was saved.
    return refusalForError(error);
  }
}
