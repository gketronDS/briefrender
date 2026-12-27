// Everything that can be checked about voice.json and its files before the database is involved.
// Reads nothing from disk. Whether a recording still fits the narration is not asked: that sound
// may have been paid for, and the text may be changed back.
import { z } from 'zod';
import { HALF_CHARACTER, refuseListedTwice } from './deck-files.ts';
import type { LocalFile } from './deck-files.ts';
import { sha256Hex } from './document-text.ts';
import { MAX_FILES, MAX_FILE_BYTES, Refused, readDocument, refusingWith } from './prepare-version.ts';
import { printable } from './refusals.ts';
import type { ProjectRefusal } from './refusals.ts';
import { SOUND_MEDIA_TYPES } from './voice-media-type.ts';
import { isSoundPath } from './voice-paths.ts';

// The voice and render commands read no larger one.
const MAX_VOICE_BYTES = 1_000_000;

// Only what saving relies on. The voice command, which owns the format, checks the rest.
const VoiceSchema = z.object({
  format: z.literal('briefrender-voice/1'),
  scenes: z.array(z.object({
    file: z.string(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })),
});
type VoiceEntry = z.output<typeof VoiceSchema>['scenes'][number];

export interface VoiceInput {
  // The text of voice.json, byte for byte.
  voiceText: string;
  // What the job folder holds, with the types that voiceMediaType found. Files that voice.json
  // does not name are left out.
  files: LocalFile[];
}

export interface PreparedVoice {
  voiceText: string;
  voiceSha256: string;
  // The files voice.json names, each once.
  files: LocalFile[];
}

export type PrepareVoiceResult = { status: 'ready'; prepared: PreparedVoice } | { status: 'refused'; refusal: ProjectRefusal };

export function prepareVoice(input: VoiceInput): PrepareVoiceResult {
  return refusingWith(() => prepare(input));
}

function prepare({ voiceText, files }: VoiceInput): PreparedVoice {
  const { scenes } = readDocument('voice.json', parseText(voiceText), (raw) => VoiceSchema.parse(raw));
  const listedTwice = refuseListedTwice(files);
  if (listedTwice !== null) {
    throw new Refused(listedTwice.code, listedTwice.message);
  }
  const filesByPath = new Map(files.map((file) => [file.path, file]));
  // By path, because two scenes may use one file.
  const chosen = new Map<string, LocalFile>();
  for (const entry of scenes) {
    chosen.set(entry.file, findSound(entry, filesByPath));
  }
  if (chosen.size > MAX_FILES) {
    throw new Refused('too_many_files', `voice.json names ${chosen.size} files; at most ${MAX_FILES} can be saved.`);
  }
  return { voiceText, voiceSha256: sha256Hex(voiceText), files: [...chosen.values()] };
}

function parseText(voiceText: string): unknown {
  if (Buffer.byteLength(voiceText) > MAX_VOICE_BYTES) {
    throw new Refused('too_large', 'voice.json is larger than 1 MB, so it cannot be saved.');
  }
  if (HALF_CHARACTER.test(voiceText)) {
    throw new Refused('invalid_document', 'voice.json holds half a character, so it cannot be saved as it is written.');
  }
  try {
    return JSON.parse(voiceText);
  } catch {
    throw new Refused('invalid_document', 'voice.json is not valid JSON, so it cannot be saved.');
  }
}

function findSound({ file: path, sha256 }: VoiceEntry, filesByPath: ReadonlyMap<string, LocalFile>): LocalFile {
  const shownPath = printable(path);
  if (!isSoundPath(path)) {
    throw new Refused('unsafe_file_path', `voice.json names the sound file ${shownPath}, which is not the path of a sound file inside the folder.`);
  }
  const file = filesByPath.get(path);
  if (file === undefined) {
    throw new Refused('file_missing', `The file ${shownPath}, which voice.json names, is missing.`);
  }
  if (file.sha256 !== sha256) {
    throw new Refused('file_changed', `The file ${shownPath} is not the one voice.json describes: its contents have changed.`);
  }
  if (!SOUND_MEDIA_TYPES.includes(file.mediaType)) {
    throw new Refused('invalid_document', `The file ${shownPath} is not a kind of sound that can be saved.`);
  }
  return withinSizeLimit(file);
}

function withinSizeLimit(file: LocalFile): LocalFile {
  if (file.sizeBytes > MAX_FILE_BYTES) {
    throw new Refused('too_large', `The file ${printable(file.path)} is larger than 2 GB, so it cannot be saved.`);
  }
  return file;
}
