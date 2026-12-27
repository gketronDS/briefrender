// Which take a scene uses. A chosen take is copied to voice/<scene id>.<ending>, where the voice
// command looks for a person's own recordings, and the scene's entry in voice.json names it.
// The caller holds the folder's voice lock. File system errors are thrown.
import { randomBytes } from 'node:crypto';
import { copyFile, readdir, rename, rm } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { Scene, VideoPlan } from '../../../../packages/contracts/src/video-plan.ts';
import { quoted } from '../../../../packages/contracts/src/printable-text.ts';
import { movesFitAudio } from '../../../../packages/render/src/scene-timing.ts';
import { makeJobSubfolder } from '../job-files.ts';
import { filesDriver } from './files-driver.ts';
import { removeUnusedClips } from './generated-clips.ts';
import { measureClip } from './measure-clip.ts';
import { keepOwnRecordings } from './own-recordings.ts';
import { sceneEntry, writeVoiceFile } from './produce-voice.ts';
import { readTakes } from './takes.ts';
import type { Take } from './takes.ts';
import { fileSha256, inspectClip, narrationSha256, readVoiceEntries, VOICE_FILE } from './voice-file.ts';
import type { VoiceEntry } from './voice-file.ts';
import { movesDoNotFit, voiceFolderOutside } from './voice-issues.ts';

export interface TakeWork {
  realJobFolder: string;
  plan: VideoPlan;
  ffprobe: string;
}

// Null when it was done.
export type TakeProblem = { problem: string } | null;

interface FolderState {
  takes: Take[];
  // Of the present voice.json; none when there is no such file.
  entries: VoiceEntry[];
}

// Nothing is done when either file cannot be used: what the other scenes have would be lost.
async function readFolderState(realJobFolder: string): Promise<FolderState | { problem: string }> {
  const takesRead = await readTakes(realJobFolder);
  if ('problem' in takesRead) {
    return takesRead;
  }
  const voiceRead = await readVoiceEntries(realJobFolder);
  if (voiceRead !== null && 'issue' in voiceRead) {
    return { problem: voiceRead.issue.message };
  }
  return { takes: takesRead.takes, entries: voiceRead?.entries ?? [] };
}

// voice.json with another entry for one scene, or with none. The other scenes keep theirs as they
// are, and entries of scenes that the plan no longer has are left out. Without any entry the file
// goes: `render` makes a silent video of a folder without voice.json, but refuses an empty list.
async function replaceEntry(work: TakeWork, earlier: VoiceEntry[], sceneId: string, entry: VoiceEntry | undefined): Promise<void> {
  const entryOf = new Map(earlier.map((one) => [one.scene_id, one]));
  const entries = work.plan.scenes.flatMap((scene) => (scene.id === sceneId ? entry : entryOf.get(scene.id)) ?? []);
  const earlierFiles = earlier.map((one) => one.file);
  if (entries.length > 0) {
    await writeVoiceFile(work.realJobFolder, entries, earlierFiles);
    return;
  }
  await rm(join(work.realJobFolder, VOICE_FILE), { force: true });
  await removeUnusedClips(work.realJobFolder, earlierFiles, []);
}

// Starts with a dot: a name that starts with the scene's id would look like a recording of it.
const STAGED_NAME = /^\.take-[0-9a-f]{12}\.tmp$/;

function newStagedName(): string {
  return `.take-${randomBytes(6).toString('hex')}.tmp`;
}

// A killed program leaves its copy behind, up to 100 MB. Whoever holds the voice lock is the only
// one that makes these, so every one that is there now is an old one.
async function removeOldStaged(voiceFolder: string): Promise<void> {
  const found = await readdir(voiceFolder, { withFileTypes: true });
  const old = found.filter((entry) => entry.isFile() && STAGED_NAME.test(entry.name));
  await Promise.all(old.map((entry) => rm(join(voiceFolder, entry.name), { force: true })));
}

// Copies the take beside its new place and checks the copy, so that the bytes that were checked
// are the bytes that are used.
async function stageTake(work: TakeWork, scene: Scene, take: Take, stagedPath: string): Promise<TakeProblem> {
  const inspected = await inspectClip(work.realJobFolder, scene.id, take.file);
  if ('issue' in inspected) {
    return { problem: `The take ${take.file} is missing or cannot be read, so nothing was changed.` };
  }
  await copyFile(inspected.path, stagedPath);
  if ((await fileSha256(stagedPath)) !== take.sha256) {
    return { problem: `The take ${take.file} is no longer the recording that was saved, so it was not used and nothing was changed.` };
  }
  const measured = await measureClip(stagedPath, take.file, scene.id, work.ffprobe);
  if ('issue' in measured) {
    return { problem: measured.issue.message };
  }
  return movesFitAudio(scene, measured.durationMs) ? null : { problem: movesDoNotFit(scene.id).message };
}

async function putInPlace(work: TakeWork, scene: Scene, take: Take, state: FolderState, stagedPath: string): Promise<TakeProblem> {
  const before = state.entries.find((entry) => entry.scene_id === scene.id);
  const kept = await keepOwnRecordings(work.realJobFolder, scene, before, state.takes, work.ffprobe);
  if ('problem' in kept) {
    return kept;
  }
  // A take that was an .mp3 stays one: the reader is chosen by the ending.
  const file = `voice/${scene.id}${extname(take.file)}`;
  await rename(stagedPath, join(work.realJobFolder, file));
  // The voice step refuses two recordings of one scene. These are takes by now.
  const others = kept.files.filter((other) => other !== file);
  await Promise.all(others.map((other) => rm(join(work.realJobFolder, other), { force: true })));

  const made = await sceneEntry(scene, before, filesDriver(), { realJobFolder: work.realJobFolder, ffprobe: work.ffprobe, madeFiles: [] });
  if ('issue' in made) {
    return { problem: `The take is in place, but voice.json could not be changed: ${made.issue.message}` };
  }
  // A take that was converted shows no damage itself, but the list of takes knows of it.
  const entry: VoiceEntry = take.maybe_damaged === true ? { ...made.entry, maybe_damaged: true } : made.entry;
  await replaceEntry(work, state.entries, scene.id, entry);
  return null;
}

export async function chooseTake(work: TakeWork, scene: Scene, takeNumber: number, acceptOtherWords: boolean): Promise<TakeProblem> {
  const state = await readFolderState(work.realJobFolder);
  if ('problem' in state) {
    return state;
  }
  const take = state.takes.find((one) => one.scene_id === scene.id && one.number === takeNumber);
  if (take === undefined) {
    return { problem: `Scene ${quoted(scene.id)} has no take ${takeNumber}, so nothing was changed.` };
  }
  if (take.narration_sha256 !== narrationSha256(scene.narration.text) && !acceptOtherWords) {
    return { problem: `Take ${takeNumber} of scene ${quoted(scene.id)} was recorded for other words than the scene has now, so nothing was changed.` };
  }
  const folder = await makeJobSubfolder(work.realJobFolder, ['voice']);
  if (folder === 'outside') {
    return { problem: voiceFolderOutside().message };
  }
  await removeOldStaged(folder.path);
  const stagedPath = join(folder.path, newStagedName());
  try {
    return (await stageTake(work, scene, take, stagedPath)) ?? (await putInPlace(work, scene, take, state, stagedPath));
  } finally {
    await rm(stagedPath, { force: true });
  }
}

// The scene stops using a recording; each one stays as a take. Audio that a voice made stays too.
export async function clearRecording(work: TakeWork, scene: Scene): Promise<TakeProblem> {
  const state = await readFolderState(work.realJobFolder);
  if ('problem' in state) {
    return state;
  }
  const before = state.entries.find((entry) => entry.scene_id === scene.id);
  const kept = await keepOwnRecordings(work.realJobFolder, scene, before, state.takes, work.ffprobe);
  if ('problem' in kept) {
    return kept;
  }
  // voice.json first: when it cannot be written, the files it names are still there.
  if (before?.driver === 'files') {
    await replaceEntry(work, state.entries, scene.id, undefined);
  }
  await Promise.all(kept.files.map((file) => rm(join(work.realJobFolder, file), { force: true })));
  return null;
}
