// Compares a job folder with the saved version it came from.
import type { Principal } from '../../../packages/server/src/ports.ts';
import type { LocalFile } from '../../../packages/server/src/projects/deck-files.ts';
import { findVoiceTracks } from '../../../packages/server/src/projects/find-voice-tracks.ts';
import { openProject } from '../../../packages/server/src/projects/open-project.ts';
import type { OpenedFile } from '../../../packages/server/src/projects/open-project.ts';
import type { PreparedVersion } from '../../../packages/server/src/projects/prepare-version.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { settleVoiceTrack } from '../../../packages/server/src/projects/record-voice-track.ts';
import { settleSave } from '../../../packages/server/src/projects/save-version.ts';
import type { SettledSave } from '../../../packages/server/src/projects/save-version.ts';
import { withoutKeptCopies } from './newest-copies.ts';
import { prepareFolder } from './project-folder.ts';
import { readProjectLink, tryToLink } from './project-link.ts';
import type { PendingRequest, ProjectLink } from './project-link.ts';
import { folderProblem, withJobFolder } from './project-outcome.ts';
import type { NotKnown } from './project-outcome.ts';
import { refusalForError, refused } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';
import { findMissingFiles, readOriginalState } from './stored-files.ts';
import { whatIsNotKept } from './unstored-files.ts';
import type { NotKept } from './unstored-files.ts';
import { readFolderVoice } from './voice-in-folder.ts';
import type { FolderVoice } from './voice-in-folder.ts';
import { compareVoice } from './voice-state.ts';
import type { VoiceState } from './voice-state.ts';

// Paths of pictures and sound that are kept but are not in the objects folder. One path can be in
// both lists, because it can stand for two stored files: a clip that was edited after the voice
// was made.
export interface MissingFiles {
  // Those that a save stores again from this folder.
  inFolder: string[];
  // Those that this folder does not hold, or holds with other contents.
  elsewhere: string[];
}

export interface FolderState {
  projectId: string;
  projectName: string;
  // The version the folder came from, and the project's newest one.
  versionNumber: number;
  headVersion: number;
  // The documents that differ from that version. Empty means that they are saved.
  changed: ('deck.json' | 'plan.json')[];
  // Whether the folder now holds a deck with another id, as after a folder was copied for a new video.
  hasOtherDeck: boolean;
  // Compared with the track the folder came from, and with the project's newest.
  voice: VoiceState;
  // Why the folder's voice cannot be kept, or null.
  voiceProblem: Refused | null;
  missingFiles: MissingFiles;
  notKept: NotKept;
}

// The version that an interrupted save turned out to have made, or the number of its voice track;
// null when there was none. It is told only once, so a failure after that must not swallow it.
interface Recovered {
  recoveredVersion: number | null;
  recoveredTrack: number | null;
}

export type FailedStatus = (Refused | NotKnown) & Recovered;

export async function folderState(services: ProjectServices, principal: Principal, folder: string): Promise<{ status: 'known'; state: FolderState } | FailedStatus> {
  let recovered: Recovered = { recoveredVersion: null, recoveredTrack: null };
  try {
    const linked = await linkForReading(services, principal, folder);
    if (linked.status !== 'linked') {
      return { ...linked, ...recovered };
    }
    recovered = { recoveredVersion: linked.wasRecovered ? linked.link.versionNumber : null, recoveredTrack: linked.recoveredTrack };
    const compared = await compareWithProject(services, principal, folder, linked.link);
    return compared.status === 'refused' ? { ...compared, ...recovered } : { status: 'known', state: compared.state };
  } catch (error) {
    return { ...refusalForError(error), ...recovered };
  }
}

export type LinkedFolder = {
  status: 'linked';
  link: ProjectLink;
  // Whether an interrupted save turned out to have worked. `link` then names what it saved.
  wasRecovered: boolean;
  // The same for an interrupted voice: the number of its track, or null.
  recoveredTrack: number | null;
  // Why project.json could not be written after that, or null. The answer is known all the same.
  linkProblem: string | null;
};

// Only looking needs no lock. Settling an interrupted save does, because it writes project.json.
async function linkForReading(services: ProjectServices, principal: Principal, folder: string): Promise<LinkedFolder | Refused | NotKnown> {
  const problem = await folderProblem(folder);
  if (problem !== null) {
    return problem;
  }
  const found = await readLink(folder);
  if (found.status === 'refused' || found.link.pending === null) {
    return found;
  }
  return withJobFolder(folder, () => readSettledLink(services, principal, folder));
}

export async function readLink(folder: string): Promise<LinkedFolder | Refused> {
  const found = await readProjectLink(folder);
  if (found.status === 'none') {
    return refused('not_linked', 'This folder does not belong to a saved project yet. To save it, use project create.');
  }
  return found.status === 'refused' ? found : { ...found, wasRecovered: false, recoveredTrack: null, linkProblem: null };
}

// Finds out first what became of a save, or of its voice, whose answer never arrived. Without that, the next save
// would be told that somebody else had made a newer version. The caller holds the plan lock.
export async function readSettledLink(services: ProjectServices, principal: Principal, folder: string): Promise<LinkedFolder | Refused | NotKnown> {
  const found = await readLink(folder);
  if (found.status === 'refused' || found.link.pending === null) {
    return found;
  }
  const { projectId, pending } = found.link;
  const settled = await settlePending(services, principal, projectId, pending);
  if (settled.status === 'unavailable') {
    return { status: 'unknown', message: `The database cannot be reached, so it is still not known whether ${EARLIER_REQUEST[pending.kind]}. Run the same command again; it cannot save twice.` };
  }
  if (settled.status === 'refused') {
    const isBusy = settled.refusal.code === 'project_busy';
    return isBusy ? { status: 'unknown', message: `Another save is still running, so it is not known yet whether ${EARLIER_REQUEST[pending.kind]}. Run the same command again.` } : settled;
  }
  const wasSaved = settled.status === 'saved';
  const link: ProjectLink = { ...found.link, ...(wasSaved ? settled.changes : {}), pending: null };
  const problem = await tryToLink(folder, link);
  // When nothing had been saved, the note that stays behind is only looked up once more.
  return {
    status: 'linked',
    link,
    wasRecovered: wasSaved && pending.kind === 'version',
    recoveredTrack: wasSaved ? settled.trackNumber : null,
    linkProblem: wasSaved ? problem : null,
  };
}

const EARLIER_REQUEST: Record<PendingRequest['kind'], string> = {
  version: 'the earlier save worked',
  voice: 'the voice of the earlier save was kept',
};

type Settled =
  // What the folder now is, for project.json. The number is set for a voice.
  | { status: 'saved'; changes: Partial<ProjectLink>; trackNumber: number | null }
  | Exclude<SettledSave, { status: 'saved' }>;

async function settlePending(services: ProjectServices, principal: Principal, projectId: string, { kind, mutationId }: PendingRequest): Promise<Settled> {
  if (kind === 'voice') {
    const settled = await settleVoiceTrack(services, principal, { projectId, mutationId });
    return settled.status === 'saved' ? { status: 'saved', changes: { voiceTrackId: settled.track.id }, trackNumber: settled.track.number } : settled;
  }
  const settled = await settleSave(services, principal, { projectId, mutationId });
  if (settled.status !== 'saved') {
    return settled;
  }
  const { versionNumber, versionId } = settled.version;
  return { status: 'saved', changes: { versionNumber, versionId }, trackNumber: null };
}

export interface ComparedFolder {
  status: 'compared';
  prepared: PreparedVersion;
  // As it was when the deck and the plan were read.
  voice: FolderVoice;
  state: FolderState;
}

export async function compareWithProject(services: ProjectServices, principal: Principal, folder: string, link: ProjectLink): Promise<ComparedFolder | Refused> {
  const ready = await prepareFolder(folder);
  if (ready.status === 'refused') {
    return ready;
  }
  const folderVoice = await readFolderVoice(folder);
  const { projectId, versionNumber, versionId } = link;
  const opened = await openProject(services, principal, { projectId, versionNumber });
  if (opened.status === 'refused') {
    return opened;
  }
  const { project } = opened;
  if (project.version.versionId !== versionId) {
    return refused('version_not_found', 'This project has no version with the id this folder started from. Perhaps the database was restored from a backup.');
  }
  const { prepared, job } = ready;
  const changed: FolderState['changed'] = [];
  if (prepared.deckText !== project.deckText) {
    changed.push('deck.json');
  }
  if (prepared.planText !== project.planText) {
    changed.push('plan.json');
  }
  // Of the deck in the folder, which may come from another PowerPoint file than the saved one.
  const original = await readOriginalState(services, principal, projectId, job.deckJson);
  const savedVoice = await findVoiceTracks(services, principal, { projectId, startedFrom: link.voiceTrackId });
  const voice = compareVoice(folderVoice, savedVoice);
  const voiceFiles = [voice.track, voice.newerTrack].flatMap((track) => track?.files ?? []);
  const missing = await findMissingFiles(services.objects, [...project.files, ...voiceFiles, ...savedVoice.paidClips]);
  const missingFiles = sortMissing(missing, [...prepared.files, ...filesOf(folderVoice)]);
  const storedClips = savedVoice.paidClips.filter((clip) => !missing.includes(clip));
  const voiceFilesNotKept = await withoutKeptCopies(folder, folderVoice.leftBehind, storedClips);
  const notKept = await whatIsNotKept(folder, job, original, voiceFilesNotKept);
  const { name: projectName, headVersion } = project;
  const savedDeck = JSON.parse(project.deckText) as { id: string };
  const hasOtherDeck = savedDeck.id !== prepared.deckId;
  const voiceProblem = folderVoice.track.status === 'refused' ? folderVoice.track : null;
  const state: FolderState = {
    projectId, projectName, versionNumber, headVersion, changed, hasOtherDeck, voice, voiceProblem, missingFiles, notKept,
  };
  return { status: 'compared', prepared, voice: folderVoice, state };
}

function filesOf({ track, clips }: FolderVoice): LocalFile[] {
  return track.status === 'ready' ? [...track.prepared.files, ...clips] : clips;
}

function sortMissing(missing: OpenedFile[], localFiles: LocalFile[]): MissingFiles {
  const localHashes = new Set(localFiles.map((file) => file.sha256));
  const isInFolder = ({ object }: OpenedFile) => localHashes.has(object.sha256);
  return {
    inFolder: pathsOf(missing.filter(isInFolder)),
    elsewhere: pathsOf(missing.filter((file) => !isInFolder(file))),
  };
}

// Each once: a voice and a paid clip can be the same file.
function pathsOf(files: OpenedFile[]): string[] {
  return [...new Set(files.map((file) => file.path))];
}
