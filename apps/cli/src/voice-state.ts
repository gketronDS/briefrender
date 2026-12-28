// How the voice of a job folder relates to what its project keeps. Only comparing: it reads
// neither the folder nor the database.
import type { LocalFile } from '../../../packages/server/src/projects/deck-files.ts';
import type { FoundVoiceTracks } from '../../../packages/server/src/projects/find-voice-tracks.ts';
import type { OpenedFile, OpenedVoice } from '../../../packages/server/src/projects/open-project.ts';
import type { KeptClip } from '../../../packages/server/src/projects/paid-clip-rows.ts';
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
  // Paid clips of the folder that a save leaves as they are; see olderClipsToName.
  olderClips: string[];
}

export function compareVoice(voice: FolderVoice, saved: FoundVoiceTracks): VoiceState {
  const { startedFrom, newest } = saved;
  // The newest comes first. After a project.json is lost, or in a second copy of the folder, the
  // voice can be the newest track without the folder knowing; then there is nothing to save.
  const heldTrack = [newest, startedFrom].find((track) => track !== null && isSameVoice(voice, track)) ?? null;
  const track = heldTrack ?? startedFrom;
  const newerTrack = newest !== null && newest.id !== track?.id ? newest : null;
  const sortedClips = sortClips(voice, saved);
  return {
    status: statusOf(voice, heldTrack, startedFrom), track, newerTrack,
    newClips: findNewClips(sortedClips, saved), olderClips: olderClipsToName(voice, sortedClips),
  };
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
  olderOfTracks: LocalFile[];
}

// A folder can hold the older file of a clip only because a voice was made with it: the clip was
// edited later, in another copy. Handed in, the older file would hide the edited one. Every track
// counts, because the file stays in the folder after a new voice that does not name it. One that
// was never kept as a paid clip is handed in all the same: only so is it found again after the
// next voice.
export function sortClips({ clips }: FolderVoice, { paidClips, everKept, filesOfTracks }: FoundVoiceTracks): SortedClips {
  const newestHashes = hashesByPath(paidClips);
  const isOlderOfTrack = (clip: LocalFile) => (
    newestHashes.get(clip.path) !== clip.sha256 && isAmong(everKept, clip) && isAmong(filesOfTracks, clip)
  );
  return { toKeep: clips.filter((clip) => !isOlderOfTrack(clip)), olderOfTracks: clips.filter(isOlderOfTrack) };
}

function isAmong(files: readonly KeptClip[], { path, sha256 }: LocalFile): boolean {
  return files.some((file) => file.path === path && file.sha256 === sha256);
}

// Paths of the older clips that a person must hear about: nothing else says that the project goes
// on with another file. One that the folder's own voice uses comes back with that voice.
export function olderClipsToName({ track }: FolderVoice, { olderOfTracks }: SortedClips): string[] {
  const ownFiles = track.status === 'ready' ? track.prepared.files : [];
  return olderOfTracks.filter((clip) => !isAmong(ownFiles, clip)).map((clip) => clip.path);
}

function findNewClips({ toKeep }: SortedClips, saved: FoundVoiceTracks): string[] {
  const newestHashes = hashesByPath(saved.paidClips);
  return toKeep.filter((clip) => newestHashes.get(clip.path) !== clip.sha256).map((clip) => clip.path);
}

function hashesByPath(files: OpenedFile[]): Map<string, string> {
  return new Map(files.map(({ path, object }) => [path, object.sha256]));
}
