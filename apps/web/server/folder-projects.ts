// The videos in a folder on this computer: each direct subfolder with a deck.json or a plan.json is
// one. Links are not followed, not even inside the folder: they could lead out of it, or show one
// video twice.
import { createHash } from 'node:crypto';
import { lstat, opendir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { isSafeRelativePath } from '../../../packages/render/src/compile-manifest.ts';
import { fileSystemError } from '../../cli/src/plan-files.ts';
import { resolveJobFile } from '../../media-executor/src/job-files.ts';
import { readVoiceEntries, VOICE_FILE } from '../../media-executor/src/voice/voice-file.ts';
import { readVideoLength } from '../../script-editor/script-view.ts';
import { ProjectStoreProblem } from './project-store.ts';
import type { ProjectStore, ProjectSummary } from './project-store.ts';
import { shellWord } from './shell-word.ts';

// Far more than anyone's videos, but few enough for someone who names a wrong folder.
const MAX_ENTRIES = 2_000;
// For one list, all videos together. The audio is read too, because it sets the length of a scene.
const MAX_LIST_BYTES = 400_000_000;

type JobFile = { state: 'absent' } | { state: 'unusable' } | { state: 'usable'; bytes: number; changedAt: Date };

interface VideoFolder {
  id: string;
  name: string;
  folder: string;
  changedAt: Date | null;
  // Of deck.json, plan.json and voice.json.
  bytes: number;
  problem: string | null;
}

// A name may hold anything, so it never becomes part of an address; its hash does.
function idOf(name: string): string {
  return createHash('sha256').update(name).digest('hex').slice(0, 32);
}

async function findJobFile(realFolder: string, name: string): Promise<JobFile> {
  try {
    await lstat(join(realFolder, name));
  } catch (error) {
    return { state: fileSystemError(error)?.code === 'ENOENT' ? 'absent' : 'unusable' };
  }
  // Also refuses a link that leads out, and a pipe, which would never end.
  const resolved = await resolveJobFile(realFolder, name);
  if (typeof resolved === 'string') {
    return { state: 'unusable' };
  }
  const { size, mtime } = await stat(resolved.path);
  return { state: 'usable', bytes: size, changedAt: mtime };
}

function noScriptYet(folder: string): string {
  // A command with an invisible character in it could not be copied, or would mislead.
  if (printableSentence(folder) !== folder) {
    return 'No script yet. Give this folder a name of ordinary letters first, so that the plan command can be shown here.';
  }
  return `No script yet. This command makes a free one:\nnpm run cli -- plan ${shellWord(folder)} --stand-in`;
}

function findProblem(folder: string, deck: JobFile, plan: JobFile): string | null {
  if (deck.state === 'absent') {
    return 'This video cannot be opened, because its deck.json is missing.';
  }
  const unusable = deck.state === 'unusable' ? 'deck.json' : 'plan.json';
  if (deck.state === 'unusable' || plan.state === 'unusable') {
    return `This video cannot be opened, because its ${unusable} is not a readable file inside its folder.`;
  }
  return plan.state === 'absent' ? noScriptYet(folder) : null;
}

// Null when the folder is no video.
async function lookAt(root: string, name: string): Promise<VideoFolder | null> {
  const folder = join(root, name);
  const deck = await findJobFile(folder, 'deck.json');
  const plan = await findJobFile(folder, 'plan.json');
  const voice = await findJobFile(folder, VOICE_FILE);
  if (deck.state === 'absent' && plan.state === 'absent') {
    return null;
  }
  const usable = [deck, plan, voice].filter((file) => file.state === 'usable');
  const newest = Math.max(...usable.map((file) => file.changedAt.getTime()));
  return {
    id: idOf(name),
    name,
    folder,
    changedAt: usable.length === 0 ? null : new Date(newest),
    bytes: usable.reduce((sum, file) => sum + file.bytes, 0),
    problem: findProblem(folder, deck, plan),
  };
}

// How much has to be read for the length of the video.
async function bytesToRead({ folder, bytes }: VideoFolder): Promise<number> {
  const voice = await readVoiceEntries(folder);
  const entries = voice !== null && 'entries' in voice ? voice.entries : [];
  let total = bytes;
  for (const { file } of entries.filter((entry) => isSafeRelativePath(entry.file))) {
    const found = await stat(join(folder, file)).catch(() => null);
    total += found?.size ?? 0;
  }
  return total;
}

function summaryOf(video: VideoFolder): ProjectSummary {
  return {
    id: video.id,
    title: printableSentence(video.name),
    sceneCount: null,
    totalSeconds: null,
    changedAt: video.changedAt?.toISOString() ?? null,
    problem: video.problem,
  };
}

async function withLength(video: VideoFolder): Promise<ProjectSummary> {
  const length = await readVideoLength(video.folder);
  if (!('problems' in length)) {
    return { ...summaryOf(video), ...length };
  }
  // The person sees which folder it is; its whole path would only hide the reason.
  const reason = (length.problems[0] ?? '').replaceAll(`${video.folder}/`, '');
  return { ...summaryOf(video), problem: printableSentence(reason) };
}

function newestFirst(one: VideoFolder, other: VideoFolder): number {
  const difference = (other.changedAt?.getTime() ?? 0) - (one.changedAt?.getTime() ?? 0);
  return difference === 0 ? one.name.localeCompare(other.name, 'en') : difference;
}

async function subfolderNames(root: string): Promise<string[]> {
  const names: string[] = [];
  let entryCount = 0;
  try {
    for await (const entry of await opendir(root)) {
      entryCount += 1;
      if (entryCount > MAX_ENTRIES) {
        throw new ProjectStoreProblem(`The folder ${printableSentence(root)} holds more than ${MAX_ENTRIES} files and folders, too many for a list of videos. Start the app with another folder.`);
      }
      // A link is neither a folder nor a file here.
      if (entry.isDirectory()) {
        names.push(entry.name);
      }
    }
  } catch (error) {
    const code = fileSystemError(error)?.code;
    if (code === undefined) throw error;
    throw new ProjectStoreProblem(`Cannot read the videos folder ${printableSentence(root)} (${code}).`);
  }
  return names;
}

// Throws the error of the file system when there is no such folder.
export async function createFolderProjects(videosFolder: string): Promise<ProjectStore> {
  const root = await realpath(videosFolder);

  async function list(): Promise<ProjectSummary[]> {
    const names = await subfolderNames(root);
    const found = await Promise.all(names.map((name) => lookAt(root, name)));
    const videos = found.filter((video) => video !== null).sort(newestFirst);
    const summaries: ProjectSummary[] = [];
    let bytesLeft = MAX_LIST_BYTES;
    // One after another, so that only one deck is in memory at a time.
    for (const video of videos) {
      const bytes = video.problem === null ? await bytesToRead(video) : 0;
      // One that does not fit any more can still be opened; only its length is not known.
      const isRead = video.problem === null && bytes <= bytesLeft;
      bytesLeft -= isRead ? bytes : 0;
      summaries.push(isRead ? await withLength(video) : summaryOf(video));
    }
    return summaries;
  }

  // No path comes from the id: it only picks one of the folders that are there now.
  async function open(id: string): Promise<{ folder: string } | null> {
    const name = (await subfolderNames(root)).find((candidate) => idOf(candidate) === id);
    const video = name === undefined ? null : await lookAt(root, name);
    return video === null || video.problem !== null ? null : { folder: video.folder };
  }

  return { list, open };
}
