// Which command of the tried version is the page, and which video it shows.
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { printableLine } from '../../packages/contracts/src/printable-text.ts';
import { shellWord } from './shell-word.ts';

const COMMAND_LINE = 'apps/cli/src/main.ts';
// A version with this file has the web app: a list of all videos that opens each one in the
// script editor. An older version has only the script editor, for one video.
const APP_FILE = 'apps/cli/src/app-command.ts';
const SAMPLE_BRIEF = 'apps/media-executor/src/brief-deck/samples/week-of-pull-requests.brief.json';

// The folder the web app uses when it is given none.
export const DEFAULT_VIDEOS_FOLDER = join(homedir(), 'briefrender-videos');
const FIRST_VIDEO = 'first';

export interface Videos {
  // The folder that holds the video folders; for the web app.
  videosFolder: string;
  // The one video for the script editor. Null: `first`, or else the one changed last.
  jobFolder: string | null;
}

// `shows` says what the page will show, for the user.
export type PageCommand = { ok: true; args: string[]; shows: string } | { ok: false; problem: string[] };

export async function choosePageCommand(triedFolder: string, videos: Videos): Promise<PageCommand> {
  const { videosFolder } = videos;
  if (await isFile(join(triedFolder, APP_FILE))) {
    // The app refuses a folder that it is given and that is missing. Without one it uses this
    // same folder, and explains how to make a first video.
    const isLeftOut = videosFolder === DEFAULT_VIDEOS_FOLDER && !(await isFolder(videosFolder));
    const yours = videos.jobFolder === null ? '' : `; yours is ${shown(basename(videos.jobFolder))}`;
    return {
      ok: true,
      args: [COMMAND_LINE, 'app', ...(isLeftOut ? [] : [videosFolder])],
      shows: `The page lists the videos in ${shown(videosFolder)}${yours}.`,
    };
  }

  const jobFolder = videos.jobFolder ?? (await findVideo(videosFolder));
  if (jobFolder === null) {
    const folder = shellWord(join(videosFolder, FIRST_VIDEO));
    return {
      ok: false,
      problem: [
        `There is no video in ${shown(videosFolder)} yet, and this version needs one. Both commands are free and need no key:`,
        `  npm run cli -- brief ${SAMPLE_BRIEF} --out ${folder}`,
        `  npm run cli -- plan ${folder} --stand-in`,
        'The page starts by itself when the video is there.',
      ],
    };
  }
  return { ok: true, args: [COMMAND_LINE, 'script', jobFolder], shows: `The page shows the video ${shown(jobFolder)}.` };
}

async function findVideo(videosFolder: string): Promise<string | null> {
  const first = join(videosFolder, FIRST_VIDEO);
  if ((await findMissingFile(first)) === null) {
    return first;
  }
  let newest: { folder: string; changedAt: number } | null = null;
  const names = await readdir(videosFolder).catch(() => []);
  for (const name of names) {
    const folder = join(videosFolder, name);
    if ((await findMissingFile(folder)) !== null) {
      continue;
    }
    // A folder's own time does not change when a file in it is written again.
    const times = await Promise.all(JOB_FILES.map(async (file) => (await stat(join(folder, file))).mtimeMs));
    const changedAt = Math.max(...times);
    if (newest === null || changedAt > newest.changedAt) {
      newest = { folder, changedAt };
    }
  }
  return newest?.folder ?? null;
}

const JOB_FILES = ['deck.json', 'plan.json'];

// The first file that a video folder needs and this one lacks; null when it is a video folder.
export async function findMissingFile(jobFolder: string): Promise<string | null> {
  for (const name of JOB_FILES) {
    if (!(await isFile(join(jobFolder, name)))) {
      return name;
    }
  }
  return null;
}

async function isFile(path: string): Promise<boolean> {
  const found = await stat(path).catch(() => null);
  return found !== null && found.isFile();
}

export async function isFolder(path: string): Promise<boolean> {
  const found = await stat(path).catch(() => null);
  return found !== null && found.isDirectory();
}

function shown(path: string): string {
  return printableLine(path, { maxLength: 300 });
}
