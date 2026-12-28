// Keeps the voice of a job folder with its project: first every paid clip, because that sound cost
// money, then voice.json with the files it names. The version is saved before this. So nothing here
// throws for a reason a person can meet: each part says by itself what became of it.
import type { Principal } from '../../../packages/server/src/ports.ts';
import { findVoiceTracks } from '../../../packages/server/src/projects/find-voice-tracks.ts';
import type { FoundVoiceTracks } from '../../../packages/server/src/projects/find-voice-tracks.ts';
import { keepPaidClips } from '../../../packages/server/src/projects/keep-paid-clips.ts';
import type { PreparedVoice } from '../../../packages/server/src/projects/prepare-voice.ts';
import { storeMissingFiles } from '../../../packages/server/src/projects/project-services.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { recordVoiceTrack, voiceRequest } from '../../../packages/server/src/projects/record-voice-track.ts';
import { tryToLink, writeLink } from './project-link.ts';
import type { ProjectLink } from './project-link.ts';
import { reportOutcome } from './project-outcome.ts';
import type { NotKnown } from './project-outcome.ts';
import { returningRefusals } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';
import type { FolderVoice } from './voice-in-folder.ts';
import { compareVoice, olderClipsToName, sortClips } from './voice-state.ts';
import type { VoiceState } from './voice-state.ts';

export type KeptClips =
  | {
    status: 'kept';
    added: number;
    // Those of the added clips that the project had another file of.
    replaced: string[];
    // Those of them whose other file a voice of the project was made with.
    replacedOfTracks: string[];
    // Clips that were not added, because the project has a newer file; see olderClipsToName.
    older: string[];
    // Files that had gone missing from the objects folder.
    storedAgain: string[];
  }
  | Refused
  | NotKnown;

export type KeptTrack =
  // `newerTrack` is set when this voice was kept before, under `number`, and another one since. The
  // project then opens with that one.
  | { status: 'kept'; number: number; newerTrack: number | null; storedAgain: string[]; linkProblem: string | null }
  // There was nothing to save; `state` says why.
  | { status: 'unchanged'; state: VoiceState; storedAgain: string[]; linkProblem: string | null }
  // It was found to be saved a moment earlier, and could not be compared again.
  | { status: 'not_compared_again'; problem: Refused }
  | Refused
  | NotKnown;

export interface KeptVoice {
  clips: KeptClips;
  track: KeptTrack;
  // Word times that voice.json names and that are missing or damaged. The voice is kept without them.
  withoutTimes: string[];
}

interface VoiceToKeep {
  folder: string;
  // Of the version that the folder now is. It has no pending request.
  link: ProjectLink;
  voice: FolderVoice;
  // What the caller found when it compared the voice with the project, or null when it did not.
  stateBefore: VoiceState | null;
}

// The caller holds the plan lock. Of the folder's files, only project.json is changed.
export async function keepVoice(services: ProjectServices, principal: Principal, input: VoiceToKeep): Promise<KeptVoice> {
  const clips = await returningRefusals(() => keepClips(services, principal, input));
  const track = await returningRefusals(() => keepTrack(services, principal, input));
  const withoutTimes = input.voice.track.status === 'ready' ? input.voice.track.prepared.leftOut : [];
  return { clips, track, withoutTimes };
}

async function keepClips(services: ProjectServices, principal: Principal, { link, voice }: VoiceToKeep): Promise<KeptClips> {
  if (voice.clips.length === 0) {
    return { status: 'kept', added: 0, replaced: [], replacedOfTracks: [], older: [], storedAgain: [] };
  }
  const { projectId, voiceTrackId } = link;
  const saved = await findVoiceTracks(services, principal, { projectId, startedFrom: voiceTrackId });
  const sortedClips = sortClips(voice, saved);
  const { toKeep, olderOfTracks } = sortedClips;
  const olderStoredAgain = await storeMissingFiles(services, principal, olderOfTracks);
  // Needs no note in project.json: asked again, it adds only what is not kept yet.
  const outcome = reportOutcome(await keepPaidClips(services, principal, { projectId, files: toKeep }));
  if (outcome.status !== 'committed') {
    return outcome;
  }
  const { added, replaced, storedAgain } = outcome.value;
  return {
    status: 'kept', added, replaced,
    replacedOfTracks: replaced.filter((path) => pathsUsedByTracks(saved).includes(path)),
    older: olderClipsToName(voice, sortedClips),
    storedAgain: [...olderStoredAgain, ...storedAgain],
  };
}

// Paths of the clips whose newest file, as it was before this save, is a file of some track.
function pathsUsedByTracks({ paidClips, filesOfTracks }: FoundVoiceTracks): string[] {
  const usedClips = paidClips.filter(({ path, object }) => filesOfTracks.some((file) => file.path === path && file.sha256 === object.sha256));
  return usedClips.map((clip) => clip.path);
}

async function keepTrack(services: ProjectServices, principal: Principal, input: VoiceToKeep): Promise<KeptTrack> {
  const { folder, link, voice, stateBefore } = input;
  if (voice.track.status === 'refused') {
    return voice.track;
  }
  const { projectId, voiceTrackId } = link;
  const saved = await returningRefusals(() => findVoiceTracks(services, principal, { projectId, startedFrom: voiceTrackId }));
  if ('status' in saved) {
    if (stateBefore?.status === 'same') {
      return { status: 'not_compared_again', problem: saved };
    }
    // A folder without a voice loses nothing by it, so nothing is called "not kept".
    const nothingToKeep: VoiceState = { status: 'none', track: null, newerTrack: null, newClips: [], olderClips: [] };
    return voice.track.status === 'none' ? { status: 'unchanged', state: nothingToKeep, storedAgain: [], linkProblem: null } : saved;
  }
  const state = compareVoice(voice, saved);
  if (voice.track.status === 'ready' && state.status === 'changed') {
    return sendTrack(services, principal, input, voice.track.prepared, state);
  }
  const files = voice.track.status === 'ready' ? voice.track.prepared.files : [];
  const storedAgain = await storeMissingFiles(services, principal, files);
  // The voice can be a track that the folder did not know of; see compareVoice.
  const isNewToFolder = state.status === 'same' && state.track !== null && state.track.id !== voiceTrackId;
  const linkProblem = isNewToFolder ? await tryToLink(folder, { ...link, voiceTrackId: state.track?.id ?? null }) : null;
  return { status: 'unchanged', state, storedAgain, linkProblem };
}

// Notes the request in project.json before it is sent, as sendVersion does for a version.
async function sendTrack(
  services: ProjectServices, principal: Principal, { folder, link }: VoiceToKeep, prepared: PreparedVoice, state: VoiceState,
): Promise<KeptTrack> {
  const { projectId, versionId, voiceTrackId } = link;
  const request = { projectId, versionId, replaces: voiceTrackId, prepared };
  const problem = await writeLink(folder, { ...link, pending: { kind: 'voice', mutationId: voiceRequest(principal, request).mutationId } });
  if (problem !== null) {
    return problem;
  }
  const outcome = await returningRefusals(async () => reportOutcome(await recordVoiceTrack(services, principal, request)));
  if (outcome.status === 'committed') {
    const { id, number, storedAgain } = outcome.value;
    // Only a repeated request can get here past a newer track; a new one is refused as stale.
    const newerTrack = outcome.replayed ? (state.newerTrack?.number ?? null) : null;
    return { status: 'kept', number, newerTrack, storedAgain, linkProblem: await tryToLink(folder, { ...link, voiceTrackId: id }) };
  }
  if (outcome.status === 'refused') {
    // Nothing was saved, so there is nothing to find out.
    await tryToLink(folder, link);
  }
  return outcome.status === 'refused' && outcome.refusal.code === 'stale_voice' ? staleVoice(outcome, link, state) : outcome;
}

// Names both tracks: the one the folder came from, and the one that would be hidden.
function staleVoice({ refusal }: Refused, { voiceTrackId }: ProjectLink, { track }: VoiceState): Refused {
  const { newestVoice } = refusal;
  const newest = newestVoice ? `its newest is track ${newestVoice.number}` : 'it has no voice now';
  return { status: 'refused', refusal: { ...refusal, message: `${originOf(track, voiceTrackId)} ${newest}.` } };
}

function originOf(track: VoiceState['track'], voiceTrackId: string | null): string {
  if (track !== null) {
    return `your folder came from voice track ${track.number} of the project, but`;
  }
  return voiceTrackId === null
    ? 'the project has a voice that your folder did not come from;'
    : 'your folder came from a voice track that this project does not have;';
}
