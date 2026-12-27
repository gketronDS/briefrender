// Finds a picture of a job folder, and refuses one that leads out of it. The path comes from
// deck.json, so it is not trusted. Nothing is read here: a caller reads only the path it gets.
import { realpath, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

export type FoundPicture = { status: 'found'; realPath: string } | { status: 'missing' } | { status: 'outside' };

export async function findJobPicture(jobFolder: string, picturePath: string): Promise<FoundPicture> {
  const realJobFolder = await realpath(jobFolder);
  let realPicture: string;
  try {
    // realpath follows links, so a link that leads elsewhere shows its true place.
    realPicture = await realpath(resolve(realJobFolder, picturePath));
  } catch {
    return { status: 'missing' };
  }
  if (!realPicture.startsWith(realJobFolder + sep)) {
    return { status: 'outside' };
  }
  const isFile = (await stat(realPicture)).isFile();
  return isFile ? { status: 'found', realPath: realPicture } : { status: 'missing' };
}
