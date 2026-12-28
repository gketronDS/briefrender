// Reads what a job folder holds of its voice, for saving: voice.json with the files it names, and
// every paid clip, whether voice.json names it or not. It writes nothing. Each file is hashed as
// it is read, and storing it checks that hash again, so a file that changes in between is refused
// and never saved half old and half new.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { LocalFile } from '../../../packages/server/src/projects/deck-files.ts';
import { choosePaidClips } from '../../../packages/server/src/projects/paid-clip-files.ts';
import { prepareVoice } from '../../../packages/server/src/projects/prepare-voice.ts';
import type { PreparedVoice } from '../../../packages/server/src/projects/prepare-voice.ts';
import { UNKNOWN_MEDIA_TYPE, VOICE_FIRST_BYTES, voiceMediaType } from '../../../packages/server/src/projects/voice-media-type.ts';
import { isPaidClipPath, isSoundPath, isTimingPath } from '../../../packages/server/src/projects/voice-paths.ts';
import { resolveJobFile } from '../../media-executor/src/job-files.ts';
import { VOICE_FILE } from '../../media-executor/src/voice/voice-file.ts';
import { readText } from './edit-files.ts';
import { readLocalFile } from './project-folder.ts';
import type { FileKind } from './project-folder.ts';
import { refused } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';
import { listVoiceFiles } from './voice-places.ts';

const MAX_VOICE_BYTES = 1_000_000;
const SOUND: FileKind = {
  firstBytes: VOICE_FIRST_BYTES,
  mediaTypeOf: (firstBytes, sizeBytes) => voiceMediaType(firstBytes, sizeBytes) ?? UNKNOWN_MEDIA_TYPE,
};

export interface FolderVoice {
  // Why the voice cannot be kept, when voice.json or a file it names is missing or damaged.
  track: { status: 'none' } | { status: 'ready'; prepared: PreparedVoice } | Refused;
  // Kept also when there is no voice.json, or one that cannot be kept.
  clips: LocalFile[];
  // What lies in the places of a voice and is not kept with the project, for the person to know.
  leftBehind: string[];
}

export async function readFolderVoice(folder: string, readFile: typeof readLocalFile = readLocalFile): Promise<FolderVoice> {
  const realFolder = await realpath(folder);
  const voiceText = await readVoiceText(folder);
  const listedPaths = await listVoiceFiles(realFolder);
  const namedPaths = typeof voiceText === 'string' ? pathsNamedBy(voiceText) : [];
  const files: LocalFile[] = [];
  let problem: Refused | null = null;
  for (const path of new Set([...namedPaths, ...listedPaths.filter(isPaidClipPath)])) {
    const file = await readInside(realFolder, path, readFile);
    if (file === null) {
      continue; // prepareVoice says so when voice.json names it.
    }
    if (!('status' in file)) {
      files.push(file);
    } else if (namedPaths.includes(path)) {
      problem ??= file;
    }
  }
  const hasChanged = JSON.stringify(await readVoiceText(folder)) !== JSON.stringify(voiceText);
  const track = hasChanged ? changedMeanwhile() : (problem ?? prepareTrack(voiceText, files));
  const { clips } = choosePaidClips(files);
  const named = track.status === 'refused' ? [VOICE_FILE, ...files.map((file) => file.path)] : [];
  const keptFiles = track.status === 'ready' ? [...clips, ...track.prepared.files] : clips;
  return { track, clips, leftBehind: await withoutKept(realFolder, [...new Set([...named, ...listedPaths])], keptFiles) };
}

function changedMeanwhile(): Refused {
  return refused('file_changed', 'voice.json changed while it was being read. Wait until no voice command is running, then save again.');
}

// Null when there is none.
async function readVoiceText(folder: string): Promise<string | null | Refused> {
  const read = await readText(join(folder, VOICE_FILE), 'voice', MAX_VOICE_BYTES);
  if (read.ok) {
    return read.text;
  }
  return read.issue.code === 'file_missing' ? null : { status: 'refused', refusal: read.issue };
}

function prepareTrack(voiceText: string | null | Refused, files: LocalFile[]): FolderVoice['track'] {
  if (voiceText === null) {
    return { status: 'none' };
  }
  return typeof voiceText === 'string' ? prepareVoice({ voiceText, files }) : voiceText;
}

const NamedFilesSchema = z.object({ scenes: z.array(z.object({ file: z.string(), timing_file: z.string().optional() })) });

// Only paths that can be saved: voice.json may come from a stranger, and nothing else it names is
// read. prepareVoice refuses the others by name, and a voice.json that this cannot read too.
function pathsNamedBy(voiceText: string): string[] {
  let raw: unknown;
  try {
    raw = JSON.parse(voiceText);
  } catch {
    return [];
  }
  const parsed = NamedFilesSchema.safeParse(raw);
  const scenes = parsed.success ? parsed.data.scenes : [];
  const sounds = scenes.map((scene) => scene.file).filter(isSoundPath);
  const times = scenes.flatMap((scene) => scene.timing_file ?? []).filter(isTimingPath);
  return [...sounds, ...times];
}

// Null when there is no such file.
export async function readInside(realFolder: string, path: string, readFile: typeof readLocalFile = readLocalFile): Promise<LocalFile | Refused | null> {
  const found = await resolveJobFile(realFolder, path);
  if (found === 'outside') {
    return refused('unsafe_file_path', `The file ${quoted(path)} is a link that leads outside the job folder, so it is not read.`);
  }
  return found === 'missing' ? null : readFile(found.path, path, SOUND);
}

// By the place on the disk and not by name: a Mac takes Voice/a.wav and voice/a.wav for one file.
async function withoutKept(realFolder: string, paths: string[], keptFiles: LocalFile[]): Promise<string[]> {
  const keptPlaces = new Set(keptFiles.map((file) => file.sourcePath));
  const places = await Promise.all(paths.map((path) => realpath(join(realFolder, path)).catch(() => null)));
  return paths.filter((_, index) => !keptPlaces.has(places[index] ?? ''));
}
