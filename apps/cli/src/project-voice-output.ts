// The sentences of the `project` commands about the voice. After `create` and `save` the version is
// saved, so none of them may sound as if the whole folder was not.
import type { CliIo } from './cli.ts';
import { printLines, reasonOf, saveCommand, shortList } from './project-output.ts';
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
  return clips.status !== 'kept' || clips.added > 0 || track.status !== 'unchanged';
}

export function voiceStoredAgain({ clips, track }: KeptVoice): string[] {
  const clipPaths = clips.status === 'kept' ? clips.storedAgain : [];
  return track.status === 'unchanged' || track.status === 'kept' ? [...clipPaths, ...track.storedAgain] : clipPaths;
}

// Gives whether the voice and every paid clip are kept.
export function printKeptVoice(io: CliIo, report: VoiceReport): boolean {
  const { clips, track } = report.voice;
  printLines(io.stdout, [...recoveredLines(report), ...clipLines(clips), ...trackLines(track), ...timesLines(report.voice)]);
  printLines(io.stderr, [...clipProblems(report), ...trackProblems(report)]);
  return clips.status === 'kept' && (track.status === 'kept' || track.status === 'unchanged');
}

function recoveredLines({ recoveredTrack }: VoiceReport): string[] {
  return recoveredTrack === null ? [] : [`The voice of the earlier save was kept: it is track ${recoveredTrack}.`];
}

function clipLines(clips: KeptVoice['clips']): string[] {
  if (clips.status !== 'kept' || clips.added === 0) {
    return [];
  }
  const files = clips.added === 1 ? '1 file' : `${clips.added} files`;
  return [`Paid voice clips, now kept with the project: ${files}.`, ...replacedLines(clips.replaced)];
}

// The folder may be the older copy, and nothing but this line would say so.
function replacedLines(paths: readonly string[]): string[] {
  if (paths.length === 0) {
    return [];
  }
  return [
    `The project had another file of these paid clips, and the one from your folder is now its newest: ${shortList(paths, paths.length)}`,
    'The other file is not deleted, but opening the project gives only the newest. If the other one is right, save the folder that holds it again.',
  ];
}

// For `project open`. No command gives such a file back, so the folder that still holds it is named.
export function hiddenClipLines(paths: readonly string[]): string[] {
  if (paths.length === 0) {
    return [];
  }
  return [
    `The newest file of these paid clips is kept but is not in this folder, because the voice uses another one: ${shortList(paths, paths.length)}`,
    'To use the newest file, run the voice command again in the folder it was saved from, and then save that folder.',
  ];
}

function trackLines(track: KeptVoice['track']): string[] {
  if (track.status === 'kept') {
    return [`The voice is kept with the project as track ${track.number}.`];
  }
  return track.status === 'unchanged' ? voiceStateLines(track.state) : [];
}

// What a person cannot see in the folder itself.
export function voiceStateLines({ status, track: savedTrack, newerTrack }: VoiceState): string[] {
  const gone = status === 'gone' ? [`voice.json is gone from your folder; the project still keeps it as voice track ${savedTrack?.number}.`] : [];
  return newerTrack === null ? gone : [...gone, `The project has a newer voice: track ${newerTrack.number}.`];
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
    case 'kept':
    case 'unchanged':
      return track.linkProblem === null ? [] : [track.linkProblem];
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
