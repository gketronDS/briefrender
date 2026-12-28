// The sentences of the `project` commands about the voice. After `create` and `save` the version is
// saved, so none of them may sound as if the whole folder was not.
import type { CliIo } from './cli.ts';
import { earlierVoiceLine, printLines, reasonOf, saveCommand, shortList } from './project-output.ts';
import type { SpareClips } from './project-open.ts';
import type { KeptVoice } from './project-voice.ts';
import type { VoiceState } from './voice-state.ts';

export interface VoiceReport {
  voice: KeptVoice;
  // The track that an earlier try turned out to have made; null when there was no such try.
  recoveredTrack: number | null;
  folder: string;
  projectId: string;
}

// Whether there was anything to save. A person reads "nothing has changed" about the voice too.
export function hadVoiceToSave({ clips, track }: KeptVoice): boolean {
  const isTrackSaved = track.status === 'unchanged' || track.status === 'not_compared_again';
  return clips.status !== 'kept' || clips.added > 0 || !isTrackSaved;
}

export function voiceStoredAgain({ clips, track }: KeptVoice): string[] {
  const clipPaths = clips.status === 'kept' ? clips.storedAgain : [];
  return track.status === 'unchanged' || track.status === 'kept' ? [...clipPaths, ...track.storedAgain] : clipPaths;
}

// Gives whether the voice and every paid clip are kept, and were looked at to the end. A voice that
// a newer one hides counts as not kept: opening the project does not give it.
export function printKeptVoice(io: CliIo, report: VoiceReport): boolean {
  const { clips, track } = report.voice;
  printLines(io.stdout, [...recoveredLines(report), ...clipLines(clips), ...trackLines(track), ...timesLines(report.voice)]);
  printLines(io.stderr, [...clipProblems(report), ...trackProblems(report)]);
  const isTrackKept = track.status === 'unchanged' || (track.status === 'kept' && track.newerTrack === null);
  return clips.status === 'kept' && isTrackKept;
}

function recoveredLines({ recoveredTrack }: VoiceReport): string[] {
  return recoveredTrack === null ? [] : [earlierVoiceLine(recoveredTrack)];
}

function clipLines(clips: KeptVoice['clips']): string[] {
  if (clips.status !== 'kept') {
    return [];
  }
  return [...addedLines(clips.added), ...replacedClipLines(clips.replaced, clips.replacedOfTracks), ...olderClipLines(clips.older)];
}

function addedLines(added: number): string[] {
  if (added === 0) {
    return [];
  }
  const files = added === 1 ? '1 file' : `${added} files`;
  return [`Paid voice clips, now kept with the project: ${files}.`];
}

// Also for `status`. The project keeps the file of the folder too, but no command may ever open the
// voice that it belongs to.
export function olderClipLines(paths: readonly string[]): string[] {
  if (paths.length === 0) {
    return [];
  }
  return [
    `The project has a newer file of these paid clips than your folder, and goes on giving that one: ${shortList(paths, paths.length)}`,
    'Yours is kept with a voice that was made with it, but opening the project may not give it. If yours is the right one, keep your folder.',
  ];
}

// Saving the folder with the other file again makes that one the newest, but not when a voice was
// made with it: see sortClips.
function replacedClipLines(replaced: readonly string[], replacedOfTracks: readonly string[]): string[] {
  const ofNoTrack = replaced.filter((path) => !replacedOfTracks.includes(path));
  return [
    ...replacedLines(ofNoTrack, 'The other file is not deleted, but opening the project gives only the newest. If the other one is right, save the folder that holds it again.'),
    ...replacedLines(replacedOfTracks, 'The other file is not deleted, because a voice of the project was made with it. '
      + 'If the other one is right, put it in the place of the one in your folder, run the voice command again, and then save your folder.'),
  ];
}

// The folder may be the older copy, and nothing but this line would say so.
function replacedLines(paths: readonly string[], advice: string): string[] {
  return paths.length === 0 ? [] : [
    `The project had another file of these paid clips, and the one from your folder is now its newest: ${shortList(paths, paths.length)}`,
    advice,
  ];
}

// For `project open`.
export function paidClipLines({ places, unreadable }: SpareClips): string[] {
  const written = places.length === 0 ? [] : [`Files of other paid voice clips in it: ${places.length}.`];
  const notWritten = unreadable.length === 0 ? [] : [
    `These paid voice clips are missing from the objects folder or damaged there, so they are not in this folder. The voice does not use them: ${shortList(unreadable, unreadable.length)}`,
  ];
  return [...written, ...notWritten];
}

// For `project open`. Every place is one folder below the file that the voice uses.
export function newestCopyLines({ places, unreadable }: SpareClips): string[] {
  const notUsed = 'The voice does not use the newest file of these paid clips. The newest';
  const copyLines = places.length === 0 ? [] : [
    `${notUsed} lies in a folder beside the one of the voice, where no command uses it: ${shortList(places, places.length)}`,
    'To use it, move it one folder up in the place of the file there, run the voice command again, and then save this folder.',
  ];
  const unreadableLines = unreadable.length === 0 ? [] : [
    `${notUsed} is missing from the objects folder or damaged there, so it is not in this folder: ${shortList(unreadable, unreadable.length)}`,
  ];
  return [...copyLines, ...unreadableLines];
}

function trackLines(track: KeptVoice['track']): string[] {
  if (track.status === 'kept') {
    return track.newerTrack === null
      ? [`The voice is kept with the project as track ${track.number}.`]
      : [`The voice of your folder was kept before, as track ${track.number}.`, newerVoiceLine(track.newerTrack)];
  }
  return track.status === 'unchanged' ? voiceStateLines(track.state) : [];
}

// What a person cannot see in the folder itself.
export function voiceStateLines({ status, track: savedTrack, newerTrack }: VoiceState): string[] {
  const gone = status === 'gone' ? [`voice.json is gone from your folder; the project still keeps it as voice track ${savedTrack?.number}.`] : [];
  return newerTrack === null ? gone : [...gone, newerVoiceLine(newerTrack.number)];
}

function newerVoiceLine(trackNumber: number): string {
  return `The project has a newer voice: track ${trackNumber}.`;
}

function timesLines({ track, withoutTimes }: KeptVoice): string[] {
  const isKept = track.status === 'kept' || track.status === 'unchanged';
  return isKept && withoutTimes.length > 0 ? [withoutTimesLine(withoutTimes)] : [];
}

export function withoutTimesLine(paths: readonly string[]): string {
  return `Word times that are missing or damaged, so the voice is kept without them: ${shortList(paths, paths.length)}`;
}

// No note is kept of the clips of an earlier try, so only this try is spoken of.
function clipProblems({ voice: { clips }, folder }: VoiceReport): string[] {
  switch (clips.status) {
    case 'kept':
      return [];
    case 'refused':
      return [`Nothing was added now to the paid clips that the project keeps: ${reasonOf(clips)}`];
    case 'unknown':
      return [notKnownLine('your paid voice clips were kept', folder)];
  }
}

function trackProblems({ voice: { track }, recoveredTrack, folder, projectId }: VoiceReport): string[] {
  switch (track.status) {
    case 'kept': {
      const advice = track.newerTrack === null ? [] : [staleVoiceAdvice(projectId)];
      return [...(track.linkProblem === null ? [] : [track.linkProblem]), ...advice];
    }
    case 'unchanged':
      return track.linkProblem === null ? [] : [track.linkProblem];
    case 'not_compared_again':
      return [`The voice is the same as the one that is saved. Nothing was looked at again: ${reasonOf(track.problem)}`];
    case 'unknown':
      return [notKnownLine('the voice was kept', folder)];
    case 'refused': {
      const what = recoveredTrack === null ? 'The voice was not kept' : 'What changed in the voice since then was not kept';
      const advice = track.refusal.code === 'stale_voice' ? [staleVoiceAdvice(projectId)] : [];
      return [`${what}: ${reasonOf(track)}`, ...advice];
    }
  }
}

function notKnownLine(what: string, folder: string): string {
  return `The database did not answer, so it is not known whether ${what}. This finds out, and cannot save twice: ${saveCommand(folder)}`;
}

function staleVoiceAdvice(projectId: string): string {
  return 'No file of your voice was changed. To go on with your voice, open the project into a new folder, put your voice.json and the files it names there in the place of the ones that came with it, '
    + `and save that folder: npm run cli -- project open ${projectId} --out <new folder>`;
}
