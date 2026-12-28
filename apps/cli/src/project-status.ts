// Compares a job folder with the saved version it came from.
import { join } from 'node:path';
import type { Principal } from '../../../packages/server/src/ports.ts';
import { openProject } from '../../../packages/server/src/projects/open-project.ts';
import type { PreparedVersion } from '../../../packages/server/src/projects/prepare-version.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { settleSave } from '../../../packages/server/src/projects/save-version.ts';
import { fileSystemError } from './plan-files.ts';
import { prepareFolder } from './project-folder.ts';
import { PROJECT_FILE, readProjectLink, tryToLink, writeProjectLink } from './project-link.ts';
import type { ProjectLink } from './project-link.ts';
import { folderProblem, withJobFolder } from './project-outcome.ts';
import type { NotKnown } from './project-outcome.ts';
import { refusalForError, refused } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';
import { findMissingFiles, readOriginalState } from './stored-files.ts';
import { whatIsNotKept } from './unstored-files.ts';
import type { NotKept } from './unstored-files.ts';

export interface FolderState {
  projectId: string;
  projectName: string;
  // The version the folder came from, and the project's newest one.
  versionNumber: number;
  headVersion: number;
  // The documents that differ from that version. Empty means that they are saved.
  changed: ('deck.json' | 'plan.json')[];
  // Whether the folder now holds a deck with another id, as after a folder was copied for a new video.
  hasOtherDeck: boolean;
  // Pictures of that version that are not in the objects folder.
  missingFiles: string[];
  notKept: NotKept;
}

// `recoveredVersion` is the version that an interrupted save turned out to have made, or null. It
// is told only once, so a failure after that must not swallow it.
export type FailedStatus = (Refused | NotKnown) & { recoveredVersion: number | null };

export async function folderState(services: ProjectServices, principal: Principal, folder: string): Promise<{ status: 'known'; state: FolderState } | FailedStatus> {
  let recoveredVersion: number | null = null;
  try {
    const linked = await linkForReading(services, principal, folder);
    if (linked.status !== 'linked') {
      return { ...linked, recoveredVersion };
    }
    recoveredVersion = linked.wasRecovered ? linked.link.versionNumber : null;
    const compared = await compareWithProject(services, principal, folder, linked.link);
    return compared.status === 'refused' ? { ...compared, recoveredVersion } : { status: 'known', state: compared.state };
  } catch (error) {
    return { ...refusalForError(error), recoveredVersion };
  }
}

export type LinkedFolder = {
  status: 'linked';
  link: ProjectLink;
  // Whether an interrupted save turned out to have worked. `link` then names what it saved.
  wasRecovered: boolean;
  // Why project.json could not be written after that, or null. The answer is known all the same.
  linkProblem: string | null;
};

// Only looking needs no lock. Settling an interrupted save does, because it writes project.json.
async function linkForReading(services: ProjectServices, principal: Principal, folder: string): Promise<LinkedFolder | Refused | NotKnown> {
  const problem = await folderProblem(folder);
  if (problem !== null) {
    return problem;
  }
  const found = await readLink(folder);
  if (found.status === 'refused' || found.link.pending === null) {
    return found;
  }
  return withJobFolder(folder, () => readSettledLink(services, principal, folder));
}

export async function readLink(folder: string): Promise<LinkedFolder | Refused> {
  const found = await readProjectLink(folder);
  if (found.status === 'none') {
    return refused('not_linked', 'This folder does not belong to a saved project yet. To save it, use project create.');
  }
  return found.status === 'refused' ? found : { ...found, wasRecovered: false, linkProblem: null };
}

// Finds out first what became of a save whose answer never arrived. Without that, the next save
// would be told that somebody else had made a newer version. The caller holds the plan lock.
export async function readSettledLink(services: ProjectServices, principal: Principal, folder: string): Promise<LinkedFolder | Refused | NotKnown> {
  const found = await readLink(folder);
  if (found.status === 'refused' || found.link.pending === null) {
    return found;
  }
  const { projectId, pending } = found.link;
  const settled = await settleSave(services, principal, { projectId, mutationId: pending.mutationId });
  if (settled.status === 'unavailable') {
    return { status: 'unknown', message: 'The database cannot be reached, so it is still not known whether the earlier save worked. Run the same command again; it cannot save twice.' };
  }
  if (settled.status === 'refused') {
    const isBusy = settled.refusal.code === 'project_busy';
    return isBusy ? { status: 'unknown', message: 'Another save is still running, so it is not known yet whether the earlier save worked. Run the same command again.' } : settled;
  }
  const wasRecovered = settled.status === 'saved';
  const { versionNumber, versionId } = wasRecovered ? settled.version : found.link;
  const link: ProjectLink = { projectId, versionNumber, versionId, pending: null };
  const problem = await tryToLink(folder, link);
  // When nothing had been saved, the note that stays behind is only looked up once more.
  return { status: 'linked', link, wasRecovered, linkProblem: wasRecovered ? problem : null };
}

export async function writeLink(folder: string, link: ProjectLink): Promise<Refused | null> {
  try {
    await writeProjectLink(folder, link);
    return null;
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return refused('file_unwritable', `Cannot write output: ${join(folder, PROJECT_FILE)} (${fileError.code})`);
  }
}

export interface ComparedFolder {
  status: 'compared';
  prepared: PreparedVersion;
  state: FolderState;
}

export async function compareWithProject(services: ProjectServices, principal: Principal, folder: string, link: ProjectLink): Promise<ComparedFolder | Refused> {
  const ready = await prepareFolder(folder);
  if (ready.status === 'refused') {
    return ready;
  }
  const { projectId, versionNumber, versionId } = link;
  const opened = await openProject(services, principal, { projectId, versionNumber });
  if (opened.status === 'refused') {
    return opened;
  }
  const { project } = opened;
  if (project.version.versionId !== versionId) {
    return refused('version_not_found', 'This project has no version with the id this folder started from. Perhaps the database was restored from a backup.');
  }
  const { prepared, job } = ready;
  const changed: FolderState['changed'] = [];
  if (prepared.deckText !== project.deckText) {
    changed.push('deck.json');
  }
  if (prepared.planText !== project.planText) {
    changed.push('plan.json');
  }
  // Of the deck in the folder, which may come from another PowerPoint file than the saved one.
  const original = await readOriginalState(services, principal, projectId, job.deckJson);
  const notKept = await whatIsNotKept(folder, job, original);
  const missingFiles = await findMissingFiles(services.objects, project.files);
  const { name: projectName, headVersion } = project;
  const savedDeck = JSON.parse(project.deckText) as { id: string };
  const hasOtherDeck = savedDeck.id !== prepared.deckId;
  return { status: 'compared', prepared, state: { projectId, projectName, versionNumber, headVersion, changed, hasOtherDeck, missingFiles, notKept } };
}
