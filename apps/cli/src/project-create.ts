// Makes a saved project from a job folder, and notes in the folder which project it now belongs to.
import { basename, resolve } from 'node:path';
import type { Principal } from '../../../packages/server/src/ports.ts';
import { createProject } from '../../../packages/server/src/projects/create-project.ts';
import type { LocalFile } from '../../../packages/server/src/projects/deck-files.ts';
import { openProject } from '../../../packages/server/src/projects/open-project.ts';
import { storeMissingFiles } from '../../../packages/server/src/projects/project-services.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import type { VersionRef } from '../../../packages/server/src/projects/version-ref.ts';
import { prepareFolder } from './project-folder.ts';
import { readProjectLink, tryToLink } from './project-link.ts';
import type { ProjectLink } from './project-link.ts';
import { readOriginal } from './project-original.ts';
import { reportOutcome, withJobFolder } from './project-outcome.ts';
import type { LeftLock, NotKnown } from './project-outcome.ts';
import { refusalForError, refused } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';
import { keepVoice } from './project-voice.ts';
import type { KeptVoice } from './project-voice.ts';
import { readOriginalState } from './stored-files.ts';
import { originalState, whatIsNotKept } from './unstored-files.ts';
import type { NotKept, OriginalState } from './unstored-files.ts';
import { readFolderVoice } from './voice-in-folder.ts';

export interface CreatedProject {
  status: 'created';
  version: VersionRef;
  // Set when an earlier, equal request had already made the project: its newest version now.
  alreadyAtVersion: number | null;
  // Pictures that had gone missing from the objects folder since then.
  storedAgain: string[];
  // The project is saved, whatever became of its voice.
  voice: KeptVoice;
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

export async function createFromFolder(services: ProjectServices, principal: Principal, input: ProjectToCreate): Promise<(CreatedProject | Refused | NotKnown) & LeftLock> {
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
  const found = await readProjectLink(folder);
  if (found.status === 'refused') {
    return found;
  }
  if (found.status === 'linked') {
    return refused('already_linked', 'This folder already belongs to a saved project. To save its changes, use project save.');
  }
  const ready = await prepareFolder(folder);
  if (ready.status === 'refused') {
    return ready;
  }
  const { prepared, job } = ready;
  const folderVoice = await readFolderVoice(folder);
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
  // The version this folder really holds, also when the project has gone on since.
  const link: ProjectLink = { projectId, versionNumber, versionId, voiceTrackId: null, pending: null };
  const linkProblem = await tryToLink(folder, link);
  // A repeated request copies nothing, and stored files may have gone missing since.
  const files = original === null ? prepared.files : [...prepared.files, original];
  const storedAgain = outcome.replayed ? await storeEarlierFiles(services, principal, outcome.value, files) : [];
  if ('status' in storedAgain) {
    return storedAgain;
  }
  const voice = await keepVoice(services, principal, { folder, link, voice: folderVoice, stateBefore: null });
  const newest = outcome.replayed ? await readNewest(services, principal, projectId, job.deckJson) : null;
  return {
    status: 'created',
    version: outcome.value,
    alreadyAtVersion: outcome.replayed ? (newest?.headVersion ?? versionNumber) : null,
    storedAgain,
    voice,
    notKept: await whatIsNotKept(folder, job, newest?.original ?? originalState(job.deckJson, original !== null), folderVoice.leftBehind),
    linkProblem,
  };
}

// The project exists already, so a refusal must say that first.
async function storeEarlierFiles(services: ProjectServices, principal: Principal, version: VersionRef, files: LocalFile[]): Promise<string[] | Refused> {
  try {
    return await storeMissingFiles(services, principal, files);
  } catch (error) {
    const { code, message } = refusalForError(error).refusal;
    return refused(code, `This project already exists, and this folder is version ${version.versionNumber} of it (${version.projectId}). ${message}`);
  }
}

// The project is saved by now, so a failure here must not be told as a failed save.
async function readNewest(
  services: ProjectServices, principal: Principal, projectId: string, deckJson: unknown,
): Promise<{ headVersion: number; original: OriginalState } | null> {
  try {
    const opened = await openProject(services, principal, { projectId });
    const original = await readOriginalState(services, principal, projectId, deckJson);
    return opened.status === 'opened' ? { headVersion: opened.project.headVersion, original } : null;
  } catch (error) {
    refusalForError(error); // Throws on what is a mistake in the program.
    return null;
  }
}
