// Lists the files of a job folder that lie where the voice command keeps them. It reads none.
import { readdir, realpath } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { comparablePath } from '../../../packages/server/src/projects/stored-path.ts';
import { fileSystemError } from './plan-files.ts';

// Where the voice command keeps what it makes and finds, compared as a Mac compares names.
const VOICE_FOLDER = 'voice';
const PAID_IN_JOB_FOLDER = 'paid-voice-';
// The Finder writes it into every folder that somebody looks at.
const FINDER_FILE = '.DS_Store';

// Every file in voice/, and the paid clips that lie in the job folder itself. A folder that cannot
// be looked through is listed itself.
export async function listVoiceFiles(realFolder: string): Promise<string[]> {
  const entries = await entriesOf(realFolder);
  if (entries === null) {
    return [`${VOICE_FOLDER}/`];
  }
  const paths: string[] = [];
  for (const { name } of entries) {
    const comparable = comparablePath(name);
    if (comparable === VOICE_FOLDER) {
      paths.push(...(await filesBelow(realFolder, name)));
    } else if (comparable.startsWith(PAID_IN_JOB_FOLDER)) {
      paths.push(name);
    }
  }
  return paths.sort();
}

async function filesBelow(realFolder: string, name: string): Promise<string[]> {
  const place = await realpath(join(realFolder, name)).catch(() => null);
  const isInside = place !== null && place.startsWith(realFolder + sep);
  const entries = isInside ? await entriesOf(place, true) : null;
  if (place === null || entries === null) {
    return [`${name}/`];
  }
  const files = entries.filter((entry) => !entry.isDirectory() && entry.name !== FINDER_FILE);
  return files.map((entry) => `${name}/${relative(place, join(entry.parentPath, entry.name))}`);
}

async function entriesOf(folder: string, recursive = false) {
  try {
    return await readdir(folder, { withFileTypes: true, recursive });
  } catch (error) {
    if (fileSystemError(error) === null) throw error;
    return null;
  }
}
