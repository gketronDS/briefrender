// Writes a saved project into a new folder that every other command can work on. The folder is
// filled under another name first and renamed when it is complete, so nobody finds half of it.
import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import { isSafeRelativePath } from '../../../packages/contracts/src/safe-path.ts';
import { ObjectStoreError } from '../../../packages/server/src/ports.ts';
import type { ObjectStore, Principal } from '../../../packages/server/src/ports.ts';
import type { KeptFile } from '../../../packages/server/src/projects/find-original.ts';
import { openProject } from '../../../packages/server/src/projects/open-project.ts';
import type { OpenedFile, OpenedProject } from '../../../packages/server/src/projects/open-project.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import type { VersionRef } from '../../../packages/server/src/projects/version-ref.ts';
import { isPaidClipPath, isSoundPath, isTimingPath } from '../../../packages/server/src/projects/voice-paths.ts';
import { VOICE_FILE } from '../../media-executor/src/voice/voice-file.ts';
import { writeOriginalInto } from './original-in-folder.ts';
import { choosePlaces } from './newest-copies.ts';
import { fileSystemError } from './plan-files.ts';
import { writeProjectLink } from './project-link.ts';
import { refusalForError, refused } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';
import { removingWhenInterrupted } from './remove-when-interrupted.ts';
import { findStoredOriginal, readOriginalState } from './stored-files.ts';
import type { OriginalState } from './unstored-files.ts';

// Files of paid clips that the voice of the opened version does not use.
export interface SpareClips {
  // Where they lie in the folder.
  places: string[];
  // Paths of the clips whose stored file is missing or damaged. The voice does without them, so the
  // project is opened all the same.
  unreadable: string[];
}

export interface OpenedFolder {
  status: 'opened';
  name: string;
  version: VersionRef;
  headVersion: number;
  original: OriginalState;
  // The name of the original in the folder; null when it was not asked for.
  originalName: string | null;
  // The number of the voice track that is in the folder, or null when the version has no voice.
  trackNumber: number | null;
  // Those at their own paths, for the voice command to find again.
  paidClips: SpareClips;
  // The newest files of paid clips that the voice hides; see OpenedProject.hiddenClips.
  newestCopies: SpareClips;
}

// Takes no plan lock: the folder is new, and the rename at the end fails when anything has
// appeared in its place.
export async function openIntoFolder(
  services: ProjectServices, principal: Principal, input: { projectId: string; versionNumber?: number; folder: string; withOriginal?: boolean },
): Promise<OpenedFolder | Refused> {
  const { projectId, versionNumber, folder } = input;
  try {
    const place = await reportingFileErrors(folder, () => findPlace(folder));
    if ('status' in place) {
      return place;
    }
    const opened = await openProject(services, principal, { projectId, versionNumber });
    if (opened.status === 'refused') {
      return opened;
    }
    const { project } = opened;
    const deckJson: unknown = JSON.parse(project.deckText);
    const wanted = input.withOriginal === true ? await findWantedOriginal(services, principal, project.version.projectId, deckJson) : null;
    if (wanted !== null && 'status' in wanted) {
      return wanted;
    }
    const filled = await reportingFileErrors(folder, () => fillPlace(services.objects, project, wanted, place));
    if (filled.status === 'refused') {
      return filled;
    }
    const original = await readOriginalState(services, principal, project.version.projectId, deckJson);
    const { name, version, headVersion, voice } = project;
    return {
      status: 'opened', name, version, headVersion, original, originalName: filled.originalName,
      trackNumber: voice?.number ?? null, paidClips: filled.paidClips, newestCopies: filled.newestCopies,
    };
  } catch (error) {
    return refusalForError(error);
  }
}

async function findWantedOriginal(services: ProjectServices, principal: Principal, projectId: string, deckJson: unknown): Promise<KeptFile | Refused> {
  const kept = await findStoredOriginal(services, principal, projectId, deckJson);
  return kept ?? refused('original_not_found', 'The PowerPoint file that this version was read from is not kept with the project. To open it without that file, leave out --with-original.');
}

async function reportingFileErrors<T>(folder: string, work: () => Promise<T>): Promise<T | Refused> {
  try {
    return await work();
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    // What a rename answers when the place is not empty any more.
    if (['ENOTEMPTY', 'EEXIST'].includes(fileError.code)) {
      return notEmpty(folder);
    }
    return fileError.code === 'ENOTDIR' ? notAFolder(folder, 'it, or a part of its path, is not a folder') : refused('file_unwritable', `Cannot write output: ${folder} (${fileError.code})`);
  }
}

interface Place {
  path: string;
  // Of the empty folder that is there already; null when there is none.
  permissions: number | null;
}

async function findPlace(folder: string): Promise<Place | Refused> {
  let path: string;
  try {
    path = await realpath(folder);
  } catch (error) {
    if (fileSystemError(error)?.code !== 'ENOENT') throw error;
    const place = resolve(folder);
    // A link to nothing is there all the same, and nothing can be renamed over it.
    return (await isLink(place)) ? notAFolder(folder, 'it is a link that leads nowhere') : { path: place, permissions: null };
  }
  const status = await stat(path);
  if (!status.isDirectory()) {
    return notAFolder(folder, 'it is not a folder');
  }
  if ((await readdir(path)).length > 0) {
    return notEmpty(folder);
  }
  if (path === process.cwd()) {
    // It would be replaced, and the terminal would be left in a folder that is gone.
    return refused('folder_not_empty', 'Cannot open into the folder you are in. Name a new folder.');
  }
  return { path, permissions: status.mode & 0o777 };
}

async function isLink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch (error) {
    if (fileSystemError(error)?.code !== 'ENOENT') throw error;
    return false;
  }
}

function notAFolder(folder: string, reason: string): Refused {
  return refused('file_unwritable', `Cannot open into ${folder}: ${reason}. Name a new folder.`);
}

function notEmpty(folder: string): Refused {
  return refused('folder_not_empty', `Cannot open into ${folder}: it already holds files. Name a new folder.`);
}

type Filled = { status: 'filled'; originalName: string | null; paidClips: SpareClips; newestCopies: SpareClips };

async function fillPlace(objects: ObjectStore, project: OpenedProject, original: KeptFile | null, place: Place): Promise<Filled | Refused> {
  await mkdir(dirname(place.path), { recursive: true });
  const partialFolder = `${place.path}.partial-${randomBytes(6).toString('hex')}`;
  return removingWhenInterrupted(partialFolder, () => fillPartialFolder(partialFolder, objects, project, original, place));
}

async function fillPartialFolder(
  partialFolder: string, objects: ObjectStore, project: OpenedProject, original: KeptFile | null, place: Place,
): Promise<Filled | Refused> {
  try {
    await mkdir(partialFolder);
    const refusal = await writeProject(objects, project, partialFolder);
    if (refusal !== null) {
      return refusal;
    }
    const paidClips = await writeSpareClips(objects, project.paidClips, project.paidClips.map((clip) => clip.path), partialFolder);
    if ('status' in paidClips) {
      return paidClips;
    }
    const newestCopies = await writeNewestCopies(objects, project, partialFolder);
    if ('status' in newestCopies) {
      return newestCopies;
    }
    const originalName = original === null ? null : await writeWantedOriginal(objects, original, partialFolder);
    if (originalName !== null && typeof originalName !== 'string') {
      return originalName;
    }
    if (place.permissions !== null) {
      await chmod(partialFolder, place.permissions);
    }
    await rename(partialFolder, place.path);
    return { status: 'filled', originalName, paidClips, newestCopies };
  } finally {
    await rm(partialFolder, { recursive: true, force: true });
  }
}

async function writeWantedOriginal(objects: ObjectStore, original: KeptFile, folder: string): Promise<string | Refused> {
  try {
    return await writeOriginalInto(objects, original, folder);
  } catch (error) {
    if (!(error instanceof ObjectStoreError)) throw error;
    return refused(error.code, `Cannot open the project with its PowerPoint file: ${error.message} To open it without that file, leave out --with-original.`);
  }
}

async function writeProject(objects: ObjectStore, project: OpenedProject, folder: string): Promise<Refused | null> {
  const { voice } = project;
  const refusal = (await writeFiles(objects, project.files, folder, isPicturePath, 'a path inside the assets folder'))
    ?? (await writeFiles(objects, voice?.files ?? [], folder, isVoicePath, 'a path for the sound of a voice'));
  if (refusal !== null) {
    return refusal;
  }
  // Exactly the texts that were saved.
  await writeFile(join(folder, 'deck.json'), project.deckText);
  if (project.planText !== null) {
    await writeFile(join(folder, 'plan.json'), project.planText);
  }
  if (voice !== null) {
    await writeFile(join(folder, VOICE_FILE), voice.voiceText);
  }
  const { projectId, versionNumber, versionId } = project.version;
  await writeProjectLink(folder, { projectId, versionNumber, versionId, voiceTrackId: voice?.id ?? null, pending: null });
  return null;
}

async function writeNewestCopies(objects: ObjectStore, { voice, paidClips, hiddenClips }: OpenedProject, folder: string): Promise<SpareClips | Refused> {
  const written = [...(voice?.files ?? []), ...paidClips].map((file) => file.path);
  const chosenPlaces = choosePlaces(hiddenClips.map((clip) => clip.path), written);
  return writeSpareClips(objects, hiddenClips, chosenPlaces, folder);
}

// `chosenPlaces` has one place in the folder for each clip.
async function writeSpareClips(objects: ObjectStore, clips: readonly OpenedFile[], chosenPlaces: readonly string[], folder: string): Promise<SpareClips | Refused> {
  const spareClips: SpareClips = { places: [], unreadable: [] };
  for (const [index, clip] of clips.entries()) {
    const place = chosenPlaces[index] as string;
    const refusal = await writeOneFile(objects, clip, folder, { place, isAllowed: isPaidClipPath, allowed: PAID_CLIP_PATH });
    if (refusal === null) {
      spareClips.places.push(place);
    } else if (['object_missing', 'object_damaged'].includes(refusal.refusal.code)) {
      spareClips.unreadable.push(clip.path);
    } else {
      return refusal;
    }
  }
  return spareClips;
}

const PAID_CLIP_PATH = 'a path for a paid voice clip';
const isPicturePath = (path: string) => isSafeRelativePath(path) && path.startsWith('assets/');
const isVoicePath = (path: string) => isSoundPath(path) || isTimingPath(path);

async function writeFiles(
  objects: ObjectStore, files: readonly OpenedFile[], folder: string, isAllowed: (path: string) => boolean, allowed: string,
): Promise<Refused | null> {
  for (const file of files) {
    const refusal = await writeOneFile(objects, file, folder, { place: file.path, isAllowed, allowed });
    if (refusal !== null) {
      return refusal;
    }
  }
  return null;
}

// `place` is where the file goes in the folder.
async function writeOneFile(
  objects: ObjectStore, { path, object }: OpenedFile, folder: string,
  { place, isAllowed, allowed }: { place: string; isAllowed: (path: string) => boolean; allowed: string },
): Promise<Refused | null> {
  // Checked on the way in too, but a database can be changed by other hands.
  if (!isAllowed(path)) {
    return refused('unsafe_file_path', `Cannot open the project: it names the file ${quoted(path)}, which is not ${allowed}.`);
  }
  try {
    await objects.getFile(object, join(folder, place));
    return null;
  } catch (error) {
    if (!(error instanceof ObjectStoreError)) throw error;
    return refused(error.code, `Cannot open the project, because of ${quoted(path)}: ${error.message}`);
  }
}
