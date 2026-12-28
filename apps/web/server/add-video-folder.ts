// Puts a new video into the videos folder. It is filled under a hidden name and gets its real name
// only when everything worked, so the list never shows half a video.
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileSystemError } from '../../cli/src/plan-files.ts';

// A folder with this beginning is a video that is being made, or what a crash left of one.
export const UNFINISHED_PREFIX = '.new-video-';
const NAME_WHEN_NOTHING_IS_LEFT = 'Video';
// File systems allow 255 bytes. This leaves room for a number behind the name.
const MAX_NAME_BYTES = 200;

function shortenedToBytes(text: string, maxBytes: number): string {
  let kept = '';
  for (const character of text) {
    if (Buffer.byteLength(kept + character) > maxBytes) {
      break;
    }
    kept += character;
  }
  return kept;
}

// A title as the name of one folder, on macOS and Linux: it holds nothing that leads elsewhere, nothing
// invisible, and does not begin with a dot, which would hide it.
export function folderNameFor(title: string): string {
  const oneLine = title
    .normalize('NFC')
    .replace(/[*?"<>]/g, ' ')
    .replace(/[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]+/gu, ' ')
    .replace(/\s*[/\\:|]+\s*/g, ' - ');
  const withoutEdges = oneLine.replace(/^[\s.-]+/, '');
  const name = shortenedToBytes(withoutEdges, MAX_NAME_BYTES).replace(/[\s.-]+$/, '');
  return name === '' ? NAME_WHEN_NOTHING_IS_LEFT : name;
}

// Making the empty folder is what claims the name: it fails when anything has that name, also for
// another program that tries at the same moment. The full folder then takes its place.
async function claimName(root: string, wantedName: string): Promise<string> {
  for (let number = 1; ; number += 1) {
    const name = number === 1 ? wantedName : `${wantedName} ${number}`;
    try {
      await mkdir(join(root, name));
      return name;
    } catch (error) {
      if (fileSystemError(error)?.code !== 'EEXIST') throw error;
    }
  }
}

async function moveIntoPlace(root: string, unfinished: string, wantedName: string): Promise<string> {
  const name = await claimName(root, wantedName);
  try {
    await rename(unfinished, join(root, name));
    return name;
  } catch (error) {
    await rmdir(join(root, name)).catch(() => undefined);
    throw error;
  }
}

// Gives the name of the new folder. Whatever `fill` throws comes out as it is, and nothing stays.
export async function addVideoFolder(root: string, title: string, fill: (folder: string) => Promise<void>): Promise<string> {
  // Not mkdtemp: only its owner could open the folder it makes.
  const unfinished = join(root, `${UNFINISHED_PREFIX}${randomUUID()}`);
  await mkdir(unfinished);
  try {
    await fill(unfinished);
    return await moveIntoPlace(root, unfinished, folderNameFor(title));
  } catch (error) {
    // The first problem is the one to tell, not one of the cleaning up.
    await rm(unfinished, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
