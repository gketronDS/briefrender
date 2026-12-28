// The videos in a folder on this computer: each direct subfolder with a deck.json, a plan.json or a
// source.json is one. A subfolder that is a link is left out, wherever it leads: it could lead out of the folder, or
// show one video twice. An editor that is already open does not ask here again before each change.
import { createHash } from 'node:crypto';
import { lstat, mkdir, opendir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { isSafeRelativePath } from '../../../packages/contracts/src/safe-path.ts';
import { SOURCE_MATERIAL_FILE } from '../../../packages/contracts/src/source-material.ts';
import { STORY_FILE } from '../../../packages/contracts/src/story.ts';
import { readDeckFile } from '../../cli/src/edit-files.ts';
import { fileSystemError } from '../../cli/src/plan-files.ts';
import { readFolderSource } from '../../cli/src/story-files.ts';
import { resolveJobFile } from '../../media-executor/src/job-files.ts';
import { readVoiceEntries, VOICE_FILE } from '../../media-executor/src/voice/voice-file.ts';
import { readVideoLength } from '../../script-editor/script-view.ts';
import { addVideoFolder, UNFINISHED_PREFIX } from './add-video-folder.ts';
import { sentenceWithoutFolder } from './problem-sentence.ts';
import { ProjectStoreProblem } from './project-store.ts';
import type { CreatedProject, OpenProject, Principal, ProjectStore, ProjectSummary } from './project-store.ts';

// Far more than anyone's videos, but few enough for someone who names a wrong folder.
const MAX_ENTRIES = 2_000;
// For one list, all videos together. The audio is read because it sets the length of a scene. Each
// deck and plan is read whatever this says: only so can the list tell which videos open.
const MAX_LIST_AUDIO_BYTES = 400_000_000;

type JobFile = { state: 'absent' } | { state: 'unusable' } | { state: 'usable'; changedAt: Date };

interface VideoFolder {
  id: string;
  name: string;
  folder: string;
  // The newest of deck.json, plan.json, voice.json, story.json and source.json.
  changedAt: Date | null;
  hasPlan: boolean;
  hasDeck: boolean;
  // What is known without reading a file.
  problem: string | null;
}

// A name may hold anything, so it never becomes part of an address; its hash does.
function idOf(name: string): string {
  return createHash('sha256').update(name).digest('hex').slice(0, 32);
}

// Also when it is taken away, or its folder is, while it is being looked at.
function stateAfter(error: unknown): JobFile {
  const isGone = ['ENOENT', 'ENOTDIR'].includes(fileSystemError(error)?.code ?? '');
  return { state: isGone ? 'absent' : 'unusable' };
}

async function findJobFile(realFolder: string, name: string): Promise<JobFile> {
  try {
    await lstat(join(realFolder, name));
  } catch (error) {
    return stateAfter(error);
  }
  // Also refuses a link that leads out, and a pipe, which would never end.
  const resolved = await resolveJobFile(realFolder, name);
  if (typeof resolved === 'string') {
    return { state: 'unusable' };
  }
  try {
    return { state: 'usable', changedAt: (await stat(resolved.path)).mtime };
  } catch (error) {
    return stateAfter(error);
  }
}

function findProblem(deck: JobFile, plan: JobFile, source: JobFile): string | null {
  // A page or a document has no deck until its first cut is made.
  if (deck.state === 'absent' && plan.state !== 'absent') {
    return 'This video cannot be opened, because its deck.json is missing.';
  }
  const files: [string, JobFile][] = [['deck.json', deck], ['plan.json', plan], ...(deck.state === 'absent' ? [[SOURCE_MATERIAL_FILE, source] as [string, JobFile]] : [])];
  const unusable = files.find(([, file]) => file.state === 'unusable')?.[0];
  return unusable === undefined ? null : `This video cannot be opened, because its ${unusable} is not a readable file inside its folder.`;
}

// Null when the folder is no video.
async function lookAt(root: string, name: string): Promise<VideoFolder | null> {
  const folder = join(root, name);
  const deck = await findJobFile(folder, 'deck.json');
  const plan = await findJobFile(folder, 'plan.json');
  const voice = await findJobFile(folder, VOICE_FILE);
  const story = await findJobFile(folder, STORY_FILE);
  const source = await findJobFile(folder, SOURCE_MATERIAL_FILE);
  if ([deck, plan, source].every((file) => file.state === 'absent')) {
    return null;
  }
  const usable = [deck, plan, voice, story, source].filter((file) => file.state === 'usable');
  const newest = Math.max(...usable.map((file) => file.changedAt.getTime()));
  return {
    id: idOf(name),
    name,
    folder,
    changedAt: usable.length === 0 ? null : new Date(newest),
    hasPlan: plan.state !== 'absent',
    hasDeck: deck.state !== 'absent',
    problem: findProblem(deck, plan, source),
  };
}

async function audioBytesOf(folder: string): Promise<number> {
  const voice = await readVoiceEntries(folder);
  const entries = voice !== null && 'entries' in voice ? voice.entries : [];
  let total = 0;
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
    state: video.hasPlan ? 'video' : 'draft',
    sceneCount: null,
    totalSeconds: null,
    changedAt: video.changedAt?.toISOString() ?? null,
    problem: video.problem,
  };
}

// Nothing can be made from a draft whose source cannot be read.
async function draftProblem({ folder, hasDeck }: VideoFolder): Promise<string | null> {
  if (!hasDeck) {
    const source = await readFolderSource(folder);
    return 'material' in source ? null : sentenceWithoutFolder(source.message, folder);
  }
  const deck = await readDeckFile(folder);
  return deck.ok ? null : sentenceWithoutFolder(deck.issue.message, folder);
}

// Reads the video. `audioBytesLeft` is what the list may still read of all audio.
async function readSummary(video: VideoFolder, audioBytesLeft: number): Promise<{ summary: ProjectSummary; audioBytesRead: number }> {
  const summary = summaryOf(video);
  const withProblem = (problem: string) => ({ summary: { ...summary, problem }, audioBytesRead: 0 });
  if (video.problem !== null) {
    return withProblem(video.problem);
  }
  if (!video.hasPlan) {
    const problem = await draftProblem(video);
    return problem === null ? { summary, audioBytesRead: 0 } : withProblem(problem);
  }
  const audioBytes = await audioBytesOf(video.folder);
  const isAudioRead = audioBytes <= audioBytesLeft;
  const length = await readVideoLength(video.folder, isAudioRead);
  if ('problems' in length) {
    return withProblem(sentenceWithoutFolder(length.problems[0] ?? '', video.folder));
  }
  return { summary: { ...summary, ...length }, audioBytesRead: isAudioRead ? audioBytes : 0 };
}

function newestFirst(one: VideoFolder, other: VideoFolder): number {
  const difference = (other.changedAt?.getTime() ?? 0) - (one.changedAt?.getTime() ?? 0);
  return difference === 0 ? one.name.localeCompare(other.name, 'en') : difference;
}

function cannotRead(videosFolder: string, code: string): ProjectStoreProblem {
  return new ProjectStoreProblem(`Cannot read the videos folder ${printableSentence(videosFolder)} (${code}).`);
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
      // A link is neither a folder nor a file here. A video that is still being made is no video yet.
      if (entry.isDirectory() && !entry.name.startsWith(UNFINISHED_PREFIX)) {
        names.push(entry.name);
      }
    }
  } catch (error) {
    const code = fileSystemError(error)?.code;
    if (code === undefined) throw error;
    throw cannotRead(root, code);
  }
  return names;
}

export interface FolderProjectsOptions {
  // A missing folder then counts as an empty one, until someone makes it.
  mayBeMissing?: boolean;
}

// Throws the error of the file system when there is no such folder, unless it may be missing.
export async function createFolderProjects(videosFolder: string, { mayBeMissing = false }: FolderProjectsOptions = {}): Promise<ProjectStore> {
  if (!mayBeMissing) {
    await realpath(videosFolder);
  }

  // Looked up each time, because the folder may be made while the app runs. Null while it is missing
  // and may be.
  async function findRoot(): Promise<string | null> {
    try {
      return await realpath(videosFolder);
    } catch (error) {
      const code = fileSystemError(error)?.code;
      if (code === undefined) throw error;
      if (code === 'ENOENT' && mayBeMissing) {
        return null;
      }
      throw cannotRead(videosFolder, code);
    }
  }

  async function list(): Promise<ProjectSummary[]> {
    const root = await findRoot();
    if (root === null) {
      return [];
    }
    const names = await subfolderNames(root);
    const found = await Promise.all(names.map((name) => lookAt(root, name)));
    const videos = found.filter((video) => video !== null).sort(newestFirst);
    const summaries: ProjectSummary[] = [];
    let audioBytesLeft = MAX_LIST_AUDIO_BYTES;
    // One after another, so that only one deck is in memory at a time.
    for (const video of videos) {
      const { summary, audioBytesRead } = await readSummary(video, audioBytesLeft);
      audioBytesLeft -= audioBytesRead;
      summaries.push(summary);
    }
    return summaries;
  }

  // No path comes from the id: it only picks one of the folders that are there now. For whom it is
  // makes no difference here: whoever runs the app may read the folder.
  async function find(id: string): Promise<VideoFolder | null> {
    const root = await findRoot();
    if (root === null) {
      return null;
    }
    const name = (await subfolderNames(root)).find((candidate) => idOf(candidate) === id);
    return name === undefined ? null : lookAt(root, name);
  }

  async function open(_principal: Principal, id: string): Promise<OpenProject | null> {
    const video = await find(id);
    if (video === null || video.problem !== null) {
      return null;
    }
    const { title, state } = summaryOf(video);
    const canOpen = state === 'video' || (await draftProblem(video)) === null;
    return canOpen ? { folder: video.folder, title, state } : null;
  }

  async function change<Result>(_principal: Principal, id: string, work: (folder: string) => Promise<Result>): Promise<Result> {
    const video = await find(id);
    if (video === null || video.problem !== null) {
      throw new ProjectStoreProblem(video?.problem ?? 'This project is not there any more. Perhaps its folder was renamed, moved or deleted.');
    }
    return work(video.folder);
  }

  async function makeRoot(): Promise<string> {
    try {
      await mkdir(videosFolder, { recursive: true });
      return await realpath(videosFolder);
    } catch (error) {
      const code = fileSystemError(error)?.code;
      if (code === undefined) throw error;
      throw new ProjectStoreProblem(`Cannot make the videos folder ${printableSentence(videosFolder)} (${code}).`);
    }
  }

  async function create(_principal: Principal, { title }: { title: string }, fill: (folder: string) => Promise<void>): Promise<CreatedProject> {
    const root = (await findRoot()) ?? (await makeRoot());
    const name = await addVideoFolder(root, title, fill);
    return { id: idOf(name), title: printableSentence(name) };
  }

  return { list, open, create, change };
}
