// The takes: every recording of a scene that was made on the script editor's page, or that a
// person had put in the voice folder and then replaced there. takes.json lists them; the files lie
// in voice/takes/<scene id>/. A take is never changed, renamed or deleted here. Which take a scene
// uses is not written down here: voice.json decides that (choose-take.ts).
import { constants } from 'node:fs';
import { copyFile, lstat, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { MAX_SCENE_AUDIO_MS } from '../../../../packages/contracts/src/render-manifest.ts';
import { CLIP_EXTENSIONS } from '../../../../packages/render/src/ffmpeg/audio-steps.ts';
import { makeJobSubfolder, resolveJobFile, syncFolderToDisk, syncToDisk, writeFileAtomically } from '../job-files.ts';
import { FILE_NAME_ID } from './produce-voice.ts';
import { withTakesLock } from './takes-lock.ts';
import { fileSha256, narrationSha256 } from './voice-file.ts';

export const TAKES_FILE = 'takes.json';
const TAKES_FORMAT = 'briefrender-takes/1';
const MAX_TAKES_FILE_BYTES = 1_000_000;
// Each takes about 400 bytes in the file.
export const MAX_TAKES = 1_000;
const MAX_TAKE_NUMBER = 999_999;

const hexSha256 = z.string().regex(/^[0-9a-f]{64}$/);

function takeFile(sceneId: string, number: number, extension: string): string {
  return `voice/takes/${sceneId}/take-${number}${extension}`;
}

const TakeSchema = z
  .object({
    scene_id: z.string().regex(FILE_NAME_ID),
    number: z.number().int().min(1).max(MAX_TAKE_NUMBER),
    file: z.string(),
    sha256: hexSha256,
    duration_ms: z.number().int().min(1).max(MAX_SCENE_AUDIO_MS),
    // Of the scene's words when it was recorded.
    narration_sha256: hexSha256,
    // 'added': a file that the person had put in the voice folder.
    origin: z.enum(['recorded', 'added']),
    // Present only when sound seemed to be lost on the way to this file, which itself may not show it.
    maybe_damaged: z.literal(true).optional(),
  })
  // The path follows from the rest, so an edited file cannot name any other.
  .refine((take) => CLIP_EXTENSIONS.some((extension) => take.file === takeFile(take.scene_id, take.number, extension)), 'a take has another file name');

const TakesFileSchema = z.object({ format: z.literal(TAKES_FORMAT), takes: z.array(TakeSchema).max(MAX_TAKES) });

export type Take = z.output<typeof TakeSchema>;

function unusable(reason: string): { problem: string } {
  return { problem: `takes.json cannot be used (${reason}), so no take can be shown, saved or used. Repair that file, or move it out of the job folder; the recordings in voice/takes stay.` };
}

async function isThere(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

// No file means no takes. A file that cannot be used is a problem, because writing a new one over
// it would lose the list.
export async function readTakes(realJobFolder: string): Promise<{ takes: Take[] } | { problem: string }> {
  const resolved = await resolveJobFile(realJobFolder, TAKES_FILE);
  if (typeof resolved === 'string') {
    // A folder or a link that leads nowhere also counts as missing there.
    const somethingIsThere = await isThere(join(realJobFolder, TAKES_FILE));
    return somethingIsThere ? unusable('it is not a file of the job folder') : { takes: [] };
  }
  let raw: unknown;
  try {
    if ((await stat(resolved.path)).size > MAX_TAKES_FILE_BYTES) {
      return unusable('it is larger than 1 MB');
    }
    raw = JSON.parse(await readFile(resolved.path, 'utf8'));
  } catch {
    return unusable('it cannot be read as JSON');
  }
  const parsed = TakesFileSchema.safeParse(raw);
  if (!parsed.success) {
    return unusable('it does not list takes as this program writes them');
  }
  const { takes } = parsed.data;
  const names = new Set(takes.map((take) => `${take.scene_id}/${take.number}`));
  return names.size === takes.length ? { takes } : unusable('a take is listed twice');
}

// Whether a recording of this scene is one of its takes, and none of the present words. The same sound
// can be listed twice.
export function isTakeOfOtherWords(takes: Take[], sceneId: string, narration: string, sha256: string): boolean {
  const same = takes.filter((take) => take.scene_id === sceneId && take.sha256 === sha256);
  const words = narrationSha256(narration);
  return same.length > 0 && same.every((take) => take.narration_sha256 !== words);
}

// The take that already holds this recording, for these words. Its file is looked at: one that is gone
// or was changed does not hold it any more.
export async function findSameRecording(realJobFolder: string, takes: Take[], wanted: { sceneId: string; path: string; narrationSha256: string }): Promise<Take | null> {
  const sha256 = await fileSha256(wanted.path);
  const listed = takes.filter((take) => take.origin === 'recorded' && take.scene_id === wanted.sceneId && take.sha256 === sha256 && take.narration_sha256 === wanted.narrationSha256);
  for (const take of listed) {
    const resolved = await resolveJobFile(realJobFolder, take.file);
    if (typeof resolved !== 'string' && (await fileSha256(resolved.path)) === sha256) {
      return take;
    }
  }
  return null;
}

export interface NewTake {
  sceneId: string;
  // The file to copy.
  sourcePath: string;
  // Set when another program may still be writing that file: the copy must then have this hash.
  sourceSha256?: string;
  extension: string;
  durationMs: number;
  narrationSha256: string;
  origin: Take['origin'];
  maybeDamaged?: boolean;
}

const TAKE_NAME = /^take-(\d{1,6})(?:\.|$)/i;

// One more than the highest number in the list or in the folder. The folder counts too: a crash
// can leave a recording there that is not listed, and it must not be written over.
async function nextNumber(folderPath: string, sceneId: string, takes: Take[]): Promise<number> {
  const listed = takes.filter((take) => take.scene_id === sceneId).map((take) => take.number);
  const inFolder = (await readdir(folderPath)).map((name) => Number(TAKE_NAME.exec(name)?.[1] ?? 0));
  return [...listed, ...inFolder].reduce((highest, number) => Math.max(highest, number), 0) + 1;
}

// For a person's own recording in the voice folder.
export function changedMeanwhile(file: string): { problem: string } {
  return { problem: `Your recording ${file} was changed by another program just now, so it was left as it is. Try again when that program has finished.` };
}

async function copyIntoFolder(realJobFolder: string, takes: Take[], added: NewTake, copiedPaths: string[]): Promise<{ take: Take } | { problem: string }> {
  const folder = await makeJobSubfolder(realJobFolder, ['voice', 'takes', added.sceneId]);
  if (folder === 'outside') {
    return { problem: 'The folder for takes in the voice folder leads outside the job folder, so nothing was saved; remove that link.' };
  }
  const number = await nextNumber(folder.path, added.sceneId, takes);
  if (number > MAX_TAKE_NUMBER) {
    return { problem: `The folder voice/takes/${added.sceneId} has no take number left, so nothing was saved.` };
  }
  const path = join(folder.path, `take-${number}${added.extension}`);
  // Fails when the file exists, also when it is a link, so nothing is ever written over.
  await copyFile(added.sourcePath, path, constants.COPYFILE_EXCL).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') {
      await rm(path, { force: true });
    }
    throw error;
  });
  copiedPaths.push(path);
  await syncToDisk(path);
  const sha256 = await fileSha256(path);
  if (added.sourceSha256 !== undefined && added.sourceSha256 !== sha256) {
    return changedMeanwhile(`voice/${added.sceneId}${added.extension}`);
  }
  const take: Take = {
    scene_id: added.sceneId,
    number,
    file: takeFile(added.sceneId, number, added.extension),
    // Of the copy: that is the file that counts from now on.
    sha256,
    duration_ms: added.durationMs,
    narration_sha256: added.narrationSha256,
    origin: added.origin,
    ...(added.maybeDamaged === true ? { maybe_damaged: true as const } : {}),
  };
  return { take };
}

// Copies the files into the folders of takes and then lists them: all of them, or none. A crash in
// between leaves only files that are not listed. File system errors are thrown. All of it is on the
// disk when this ends: the caller may then remove the file that was copied.
export async function addTakes(realJobFolder: string, newTakes: NewTake[], waitMs?: number): Promise<{ added: Take[] } | { problem: string }> {
  return withTakesLock(realJobFolder, () => addWhileLocked(realJobFolder, newTakes), waitMs);
}

// The names of the new files, and of the folders that may be new too.
async function syncTakeFolders(realJobFolder: string, added: Take[]): Promise<void> {
  const sceneFolders = new Set(added.map((take) => `voice/takes/${take.scene_id}`));
  for (const folder of [...sceneFolders, 'voice/takes', 'voice', '.']) {
    await syncFolderToDisk(join(realJobFolder, folder));
  }
}

async function addWhileLocked(realJobFolder: string, newTakes: NewTake[]): Promise<{ added: Take[] } | { problem: string }> {
  // Read here and not before the lock: another editor may have added a take meanwhile.
  const takesRead = await readTakes(realJobFolder);
  if ('problem' in takesRead) {
    return takesRead;
  }
  const { takes } = takesRead;
  if (takes.length + newTakes.length > MAX_TAKES) {
    return { problem: `The job folder can list ${MAX_TAKES} takes, and no more fit, so nothing was saved. Move takes.json and the folder voice/takes out of the job folder to start again.` };
  }
  const copiedPaths: string[] = [];
  const added: Take[] = [];
  let isListed = false;
  try {
    for (const newTake of newTakes) {
      const copied = await copyIntoFolder(realJobFolder, [...takes, ...added], newTake, copiedPaths);
      if ('problem' in copied) {
        return copied;
      }
      added.push(copied.take);
    }
    const file = { format: TAKES_FORMAT, takes: [...takes, ...added] };
    await writeFileAtomically(join(realJobFolder, TAKES_FILE), JSON.stringify(file, null, 2) + '\n', { toDisk: true });
    isListed = true;
    await syncTakeFolders(realJobFolder, added);
    return { added };
  } finally {
    if (!isListed) {
      await Promise.all(copiedPaths.map((path) => rm(path, { force: true })));
    }
  }
}
