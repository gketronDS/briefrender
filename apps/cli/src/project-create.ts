// Makes a saved project from a job folder, and notes in the folder which project it now belongs to.
import { basename, resolve } from 'node:path';
import type { Principal } from '../../../packages/server/src/ports.ts';
import { createProject } from '../../../packages/server/src/projects/create-project.ts';
import { openProject } from '../../../packages/server/src/projects/open-project.ts';
import type { OpenedProject } from '../../../packages/server/src/projects/open-project.ts';
import type { OriginalFile } from '../../../packages/server/src/projects/original-file.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import type { VersionRef } from '../../../packages/server/src/projects/version-ref.ts';
import { prepareFolder, readLocalFile } from './project-folder.ts';
import { readProjectLink, tryToLink } from './project-link.ts';
import { reportOutcome, withJobFolder } from './project-outcome.ts';
import type { NotKnown } from './project-outcome.ts';
import { refusalForError, refused } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';
import { whatIsNotKept } from './unstored-files.ts';
import type { NotKept } from './unstored-files.ts';

export interface CreatedProject {
  status: 'created';
  version: VersionRef;
  // Set when an earlier, equal request had already made the project: its newest version now.
  alreadyAtVersion: number | null;
  notKept: NotKept;
  // Why project.json could not be written, or null. The project is saved all the same.
  linkProblem: string | null;
}

export interface ProjectToCreate {
  folder: string;
  // Null for the name of the folder.
  name: string | null;
  // The PowerPoint file the deck was read from.
  originalPath: string | null;
}

export async function createFromFolder(services: ProjectServices, principal: Principal, input: ProjectToCreate): Promise<CreatedProject | Refused | NotKnown> {
  return withJobFolder(input.folder, async () => {
    try {
      return await createFromLockedFolder(services, principal, input);
    } catch (error) {
      return refusalForError(error);
    }
  });
}

async function createFromLockedFolder(services: ProjectServices, principal: Principal, input: ProjectToCreate): Promise<CreatedProject | Refused | NotKnown> {
  const { folder, originalPath } = input;
  const link = await readProjectLink(folder);
  if (link.status === 'refused') {
    return link;
  }
  if (link.status === 'linked') {
    return refused('already_linked', 'This folder already belongs to a saved project. To save its changes, use project save.');
  }
  const ready = await prepareFolder(folder);
  if (ready.status === 'refused') {
    return ready;
  }
  const { prepared, job } = ready;
  const original = originalPath === null ? null : await readOriginal(originalPath);
  if (original !== null && 'status' in original) {
    return original;
  }
  const name = input.name ?? basename(resolve(folder));
  const outcome = reportOutcome(await createProject(services, principal, { name, prepared, original }));
  if (outcome.status !== 'committed') {
    return outcome;
  }
  const { projectId, versionNumber, versionId } = outcome.value;
  const newest = outcome.replayed ? await readNewest(services, principal, projectId) : null;
  return {
    status: 'created',
    version: outcome.value,
    alreadyAtVersion: outcome.replayed ? (newest?.headVersion ?? versionNumber) : null,
    notKept: await whatIsNotKept(folder, job, newest?.hasOriginal ?? original !== null),
    // The version this folder really holds, also when the project has gone on since.
    linkProblem: await tryToLink(folder, { projectId, versionNumber, versionId, pending: null }),
  };
}

export async function readOriginal(path: string): Promise<OriginalFile | Refused> {
  const fileName = basename(path);
  const file = await readLocalFile(path, fileName);
  return 'status' in file ? file : { ...file, fileName };
}

// The project is saved by now, so a failure here must not be told as a failed save.
async function readNewest(services: ProjectServices, principal: Principal, projectId: string): Promise<OpenedProject | null> {
  try {
    const opened = await openProject(services, principal, { projectId });
    return opened.status === 'opened' ? opened.project : null;
  } catch (error) {
    refusalForError(error); // Throws on what is a mistake in the program.
    return null;
  }
}
