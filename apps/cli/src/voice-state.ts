// How the voice of a job folder relates to what its project keeps. Only comparing: it reads
// neither the folder nor the database.
import type { LocalFile } from '../../../packages/server/src/projects/deck-files.ts';
import type { FoundVoiceTracks } from '../../../packages/server/src/projects/find-voice-tracks.ts';
import type { OpenedFile, OpenedVoice } from '../../../packages/server/src/projects/open-project.ts';
import type { PreparedVoice } from '../../../packages/server/src/projects/prepare-voice.ts';
import type { FolderVoice } from './voice-in-folder.ts';

export interface VoiceState {
  // 'same' is a voice that is kept already. 'gone' is a folder that came from a track and has no
  // voice.json any more; nothing can be saved then, and the project keeps the track. 'unusable'
  // is a voice.json that cannot be kept.
  status: 'none' | 'same' | 'changed' | 'gone' | 'unusable';
  // The saved track that the folder's voice is, or else the one that it came from.
  track: OpenedVoice | null;
  // The project's newest track, when that is another one.
  newerTrack: OpenedVoice | null;
  // Paid clips of the folder that a save would make the newest of the project, by their paths.
  newClips: string[];
}

export function compareVoice(voice: FolderVoice, saved: FoundVoiceTracks): VoiceState {
  const { startedFrom, newest } = saved;
  // The newest comes first. After a project.json is lost, or in a second copy of the folder, the
  // voice can be the newest track without the folder knowing; then there is nothing to save.
  const heldTrack = [newest, startedFrom].find((track) => track !== null && isSameVoice(voice, track)) ?? null;
  const track = heldTrack ?? startedFrom;
  const newerTrack = newest !== null && newest.id !== track?.id ? newest : null;
  return { status: statusOf(voice, heldTrack, startedFrom), track, newerTrack, newClips: findNewClips(voice, saved) };
}

function statusOf({ track }: FolderVoice, heldTrack: OpenedVoice | null, startedFrom: OpenedVoice | null): VoiceState['status'] {
  switch (track.status) {
    case 'refused':
      return 'unusable';
    case 'none':
      return startedFrom === null ? 'none' : 'gone';
    case 'ready':
      return heldTrack === null ? 'changed' : 'same';
  }
}

// The files are compared too, because voice.json holds no hash of the word times.
function isSameVoice({ track }: FolderVoice, saved: OpenedVoice): boolean {
  return track.status === 'ready' && track.prepared.voiceText === saved.voiceText && holdSameFiles(track.prepared.files, saved.files);
}

function holdSameFiles(files: PreparedVoice['files'], savedFiles: OpenedFile[]): boolean {
  const savedHashes = hashesByPath(savedFiles);
  return files.length === savedFiles.length && files.every((file) => savedHashes.get(file.path) === file.sha256);
}

export interface SortedClips {
  // Those to hand in when the folder is saved.
  toKeep: LocalFile[];
  // Those that the project keeps already, and that must not become the newest of their path again.
  olderOfVoice: LocalFile[];
}

// A folder holds the older file of a clip only because its voice uses that one: the clip was edited
// later, in another copy. Handed in, the older file would hide the edited one. One that was never
// kept as a paid clip is handed in all the same: only so is it found again after the next voice.
export function sortClips({ clips }: FolderVoice, { startedFrom, paidClips, everKept }: FoundVoiceTracks): SortedClips {
  const hashesOfVoice = hashesByPath(startedFrom?.files ?? []);
  const newestHashes = hashesByPath(paidClips);
  const isOlderOfVoice = ({ path, sha256 }: LocalFile) => (
    hashesOfVoice.get(path) === sha256
    && newestHashes.get(path) !== sha256
    && everKept.some((kept) => kept.path === path && kept.sha256 === sha256)
  );
  return { toKeep: clips.filter((clip) => !isOlderOfVoice(clip)), olderOfVoice: clips.filter(isOlderOfVoice) };
}

function findNewClips(voice: FolderVoice, saved: FoundVoiceTracks): string[] {
  const newestHashes = hashesByPath(saved.paidClips);
  const { toKeep } = sortClips(voice, saved);
  return toKeep.filter((clip) => newestHashes.get(clip.path) !== clip.sha256).map((clip) => clip.path);
}

function hashesByPath(files: OpenedFile[]): Map<string, string> {
  return new Map(files.map(({ path, object }) => [path, object.sha256]));
}
