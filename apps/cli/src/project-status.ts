// Compares a job folder with the saved version it came from.
import type { Principal } from '../../../packages/server/src/ports.ts';
import { openProject } from '../../../packages/server/src/projects/open-project.ts';
import type { PreparedVersion } from '../../../packages/server/src/projects/prepare-version.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { prepareFolder } from './project-folder.ts';
import { readProjectLink } from './project-link.ts';
import type { ProjectLink } from './project-link.ts';
import { folderProblem } from './project-outcome.ts';
import { refusalForError, refused } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';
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
  notKept: NotKept;
}

export async function folderState(services: ProjectServices, principal: Principal, folder: string): Promise<{ status: 'known'; state: FolderState } | Refused> {
  try {
    const problem = await folderProblem(folder);
    if (problem !== null) {
      return problem;
    }
    const linked = await readLink(folder);
    if (linked.status === 'refused') {
      return linked;
    }
    const compared = await compareWithProject(services, principal, folder, linked.link);
    return compared.status === 'refused' ? compared : { status: 'known', state: compared.state };
  } catch (error) {
    return refusalForError(error);
  }
}

type LinkedFolder = { status: 'linked'; link: ProjectLink };

async function readLink(folder: string): Promise<LinkedFolder | Refused> {
  const found = await readProjectLink(folder);
  if (found.status === 'none') {
    return refused('not_linked', 'This folder does not belong to a saved project yet. To save it, use project create.');
  }
  return found;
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
  const notKept = await whatIsNotKept(folder, job, project.hasOriginal);
  return { status: 'compared', prepared, state: { projectId, projectName: project.name, versionNumber, headVersion: project.headVersion, changed, notKept } };
}
