// Saves what changed in a job folder as the next version of its project.
import type { Principal } from '../../../packages/server/src/ports.ts';
import type { PreparedVersion } from '../../../packages/server/src/projects/prepare-version.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { saveRequest, saveVersion } from '../../../packages/server/src/projects/save-version.ts';
import type { NextVersionRef } from '../../../packages/server/src/projects/version-ref.ts';
import { readProjectLink, tryToLink } from './project-link.ts';
import type { ProjectLink } from './project-link.ts';
import { reportOutcome, withJobFolder } from './project-outcome.ts';
import type { EarlierSave, FailedSave, LeftLock, NotKnown } from './project-outcome.ts';
import { refusalForError } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';
import { compareWithProject, readSettledLink, writeLink } from './project-status.ts';
import type { ComparedFolder, LinkedFolder } from './project-status.ts';
import { storeMissingFiles } from './stored-files.ts';
import type { NotKept } from './unstored-files.ts';

export type SavedFolder =
  // `linkProblem` says why project.json could not be written, or is null. The version is saved
  // all the same. `storedAgain` names pictures that had gone missing from the objects folder.
  // `otherDeckIn` is the project's name when this version holds another deck than the one before.
  | { status: 'saved'; projectId: string; versionNumber: number; otherDeckIn: string | null; storedAgain: string[]; notKept: NotKept; linkProblem: string | null }
  // The folder is the same as the version it came from, so there was nothing to save.
  | { status: 'unchanged'; projectId: string; versionNumber: number; headVersion: number; storedAgain: string[]; notKept: NotKept };

// Changes no file but project.json, and that only when something was saved or is not known.
export async function saveFolder(services: ProjectServices, principal: Principal, folder: string): Promise<(SavedFolder | FailedSave) & LeftLock> {
  const result = await withJobFolder(folder, () => saveLockedFolder(services, principal, folder));
  const wasNeverLocked = result.status === 'refused' && !('earlierSave' in result);
  return wasNeverLocked ? { ...result, earlierSave: await notedSave(folder) } : result;
}

async function saveLockedFolder(services: ProjectServices, principal: Principal, folder: string): Promise<SavedFolder | FailedSave> {
  const linked = await returningRefusals(() => readSettledLink(services, principal, folder));
  if (linked.status !== 'linked') {
    // Even a folder without a project may come from a `create` whose answer was lost.
    return { ...linked, earlierSave: { status: 'not_known' } };
  }
  const { versionNumber } = linked.link;
  const found: EarlierSave | null = linked.wasRecovered ? { status: 'found', versionNumber } : null;
  const compared = await returningRefusals(() => compareAndRepair(services, principal, folder, linked.link));
  if (compared.status === 'refused') {
    return { ...compared, earlierSave: found ?? { status: 'not_compared', versionNumber } };
  }
  const result = await returningRefusals(() => saveChanges(services, principal, folder, linked, compared));
  return result.status === 'saved' || result.status === 'unchanged' ? result : { ...result, earlierSave: found ?? { status: 'none' } };
}

async function returningRefusals<T>(work: () => Promise<T>): Promise<T | Refused> {
  try {
    return await work();
  } catch (error) {
    return refusalForError(error);
  }
}

// For a save that could not even begin. A project.json that cannot be read may hold a note too.
async function notedSave(folder: string): Promise<EarlierSave> {
  const found = await readProjectLink(folder);
  if (found.status === 'none') {
    return { status: 'none' };
  }
  const isSettled = found.status === 'linked' && found.link.pending === null;
  return isSettled ? { status: 'not_compared', versionNumber: found.link.versionNumber } : { status: 'not_known' };
}

type RepairedFolder = ComparedFolder & { storedAgain: string[] };

async function compareAndRepair(services: ProjectServices, principal: Principal, folder: string, link: ProjectLink): Promise<RepairedFolder | Refused> {
  const compared = await compareWithProject(services, principal, folder, link);
  if (compared.status === 'refused') {
    return compared;
  }
  // Before anything is called saved. A new deck is stored with all of its pictures anyway.
  const hasNewDeck = compared.state.changed.includes('deck.json');
  const storedAgain = hasNewDeck ? [] : await storeMissingFiles(services, principal, compared.prepared.files);
  return { ...compared, storedAgain };
}

async function saveChanges(
  services: ProjectServices, principal: Principal, folder: string, linked: LinkedFolder, compared: RepairedFolder,
): Promise<SavedFolder | Refused | NotKnown> {
  const { link, wasRecovered, linkProblem } = linked;
  const { storedAgain } = compared;
  const { projectId, versionNumber, headVersion, notKept, changed } = compared.state;
  if (changed.length === 0) {
    // After a lost answer the same command is typed again. It must say what it did save.
    return wasRecovered
      ? { status: 'saved', projectId, versionNumber, otherDeckIn: null, storedAgain, notKept, linkProblem }
      : { status: 'unchanged', projectId, versionNumber, headVersion, storedAgain, notKept };
  }
  const sent = await sendVersion(services, principal, folder, link, compared.prepared);
  if (sent.status !== 'committed') {
    return sent;
  }
  const { versionId } = sent.value;
  const problem = await tryToLink(folder, { projectId, versionNumber: sent.value.versionNumber, versionId, pending: null });
  const otherDeckIn = compared.state.hasOtherDeck ? compared.state.projectName : null;
  return { status: 'saved', projectId, versionNumber: sent.value.versionNumber, otherDeckIn, storedAgain, notKept, linkProblem: problem };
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
