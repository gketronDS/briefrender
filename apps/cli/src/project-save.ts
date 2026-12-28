// Saves what changed in a job folder as the next version of its project, and keeps its voice.
import type { Principal } from '../../../packages/server/src/ports.ts';
import type { PreparedVersion } from '../../../packages/server/src/projects/prepare-version.ts';
import { storeMissingFiles } from '../../../packages/server/src/projects/project-services.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { saveRequest, saveVersion } from '../../../packages/server/src/projects/save-version.ts';
import type { NextVersionRef } from '../../../packages/server/src/projects/version-ref.ts';
import { readProjectLink, tryToLink, writeLink } from './project-link.ts';
import type { ProjectLink } from './project-link.ts';
import { reportOutcome, withJobFolder } from './project-outcome.ts';
import type { EarlierSave, FailedSave, LeftLock, NotKnown } from './project-outcome.ts';
import { refusalForError, returningRefusals } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';
import { compareWithProject, readSettledLink } from './project-status.ts';
import type { ComparedFolder, LinkedFolder } from './project-status.ts';
import { keepVoice } from './project-voice.ts';
import type { KeptVoice } from './project-voice.ts';
import type { NotKept } from './unstored-files.ts';

// What a save that worked says besides. The version is saved, whatever became of the voice.
interface SavedParts {
  projectId: string;
  versionNumber: number;
  // Pictures that had gone missing from the objects folder.
  storedAgain: string[];
  voice: KeptVoice;
  // The voice track that an interrupted save turned out to have made, or null.
  recoveredTrack: number | null;
  notKept: NotKept;
}

export type SavedFolder =
  // `linkProblem` says why project.json could not be written, or is null. The version is saved
  // all the same. `otherDeckIn` is the project's name when this version holds another deck than
  // the one before.
  | SavedParts & { status: 'saved'; otherDeckIn: string | null; linkProblem: string | null }
  // The deck and the plan are the same as in the version the folder came from.
  | SavedParts & { status: 'unchanged'; headVersion: number };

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
  const compared = await returningRefusals(() => compareAndRepair(services, principal, folder, linked.link));
  if (compared.status === 'refused') {
    return { ...compared, earlierSave: earlierSaveOf(linked, { status: 'not_compared', versionNumber: linked.link.versionNumber }) };
  }
  const result = await returningRefusals(() => saveChanges(services, principal, folder, linked, compared));
  return result.status === 'saved' || result.status === 'unchanged' ? result : { ...result, earlierSave: earlierSaveOf(linked, { status: 'none' }) };
}

function earlierSaveOf({ link, wasRecovered, recoveredTrack }: LinkedFolder, whenNothingWasFound: EarlierSave): EarlierSave {
  if (wasRecovered) {
    return { status: 'found', versionNumber: link.versionNumber };
  }
  return recoveredTrack === null ? whenNothingWasFound : { status: 'voice_found', trackNumber: recoveredTrack };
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
  const { link, wasRecovered, recoveredTrack } = linked;
  const { storedAgain } = compared;
  const { projectId, headVersion, notKept, changed } = compared.state;
  const sent = changed.length === 0 ? null : await sendVersion(services, principal, folder, link, compared.prepared);
  if (sent !== null && sent.status !== 'committed') {
    return sent;
  }
  const saved = sent === null ? linked : await noteVersion(folder, link, sent.value);
  // Only now: from here on the version is saved, and nothing about the voice may hide that.
  const voice = await keepVoice(services, principal, {
    folder, link: saved.link, voice: compared.voice, stateBefore: compared.state.voice,
  });
  const parts = { projectId, versionNumber: saved.link.versionNumber, storedAgain, voice, recoveredTrack, notKept };
  // After a lost answer the same command is typed again. It must say what it did save.
  if (sent !== null || wasRecovered) {
    const otherDeckIn = compared.state.hasOtherDeck ? compared.state.projectName : null;
    return { ...parts, status: 'saved', otherDeckIn, linkProblem: saved.linkProblem };
  }
  return { ...parts, status: 'unchanged', headVersion };
}

async function noteVersion(folder: string, link: ProjectLink, { versionNumber, versionId }: NextVersionRef): Promise<Pick<LinkedFolder, 'link' | 'linkProblem'>> {
  const savedLink: ProjectLink = { ...link, versionNumber, versionId, pending: null };
  return { link: savedLink, linkProblem: await tryToLink(folder, savedLink) };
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
