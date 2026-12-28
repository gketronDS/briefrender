// The newest file of a paid clip, when the voice of the project uses an earlier one. The earlier
// one must lie at the clip's own path, or voice.json would not fit. So `project open` puts the
// newest into a folder beside it, in which no command looks for a voice or a paid clip.
import { realpath } from 'node:fs/promises';
import { posix } from 'node:path';
import type { OpenedFile } from '../../../packages/server/src/projects/open-project.ts';
import { filesBeside } from '../../../packages/server/src/projects/stored-path.ts';
import { readInside } from './voice-in-folder.ts';

const FOLDER = 'newest';
const COPY_PATH = /^(.*\/)?newest(?:-\d+)?\/([^/]+)$/s;

// One place for each of the paths. `written` are the paths of the other files of the folder: a
// voice.json that somebody wrote by hand can name a file in such a folder too.
export function choosePlaces(clipPaths: readonly string[], written: readonly string[]): string[] {
  const places: string[] = [];
  for (const clipPath of clipPaths) {
    places.push(freePlace(clipPath, [...written, ...places]));
  }
  return places;
}

function freePlace(clipPath: string, taken: readonly string[]): string {
  for (let number = 1; ; number += 1) {
    const folderName = number === 1 ? FOLDER : `${FOLDER}-${number}`;
    const path = posix.join(posix.dirname(clipPath), folderName, posix.basename(clipPath));
    const isFree = filesBeside([{ path }], taken).length > 0;
    if (isFree) {
      return path;
    }
  }
}

// Leaves out the copies that the project still keeps as the newest file of their clip. One that
// was edited in its folder is no such copy: it exists nowhere else.
export async function withoutKeptCopies(folder: string, paths: readonly string[], newestClips: readonly OpenedFile[]): Promise<string[]> {
  const realFolder = await realpath(folder);
  const others: string[] = [];
  for (const path of paths) {
    const clipPath = path.replace(COPY_PATH, '$1$2');
    const clip = clipPath === path ? undefined : newestClips.find((newest) => newest.path === clipPath);
    const file = clip === undefined ? null : await readInside(realFolder, path);
    const isKept = file !== null && 'sha256' in file && file.sha256 === clip?.object.sha256;
    if (!isKept) {
      others.push(path);
    }
  }
  return others;
}
