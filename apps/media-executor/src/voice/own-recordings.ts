// The recordings that lie in voice/ itself under a scene's name. The person put them there, or
// chose them from the takes. Before one is replaced or removed it must be among the takes, so
// that nothing a person recorded is ever lost.
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Scene } from '../../../../packages/contracts/src/video-plan.ts';
import { CLIP_EXTENSIONS } from '../../../../packages/render/src/ffmpeg/audio-steps.ts';
import { measureClip } from './measure-clip.ts';
import { addTakes, changedMeanwhile } from './takes.ts';
import type { NewTake, Take } from './takes.ts';
import { inspectClip, narrationSha256 } from './voice-file.ts';
import type { VoiceEntry } from './voice-file.ts';

interface OwnRecording {
  // As the voice step names it: voice/<scene id>.wav, say.
  file: string;
  extension: string;
  // The real path, inside the job folder.
  path: string;
  sha256: string;
}

// Also true for a folder and for a link that leads nowhere: something of the person's is there.
async function somethingIsAt(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

// Whether the voice step would find a recording of this scene. Only for showing it: a place that
// cannot be looked at counts as empty here, and whoever changes something there says what is wrong.
// The id must be one that can name files.
export async function hasOwnRecording(realJobFolder: string, sceneId: string): Promise<boolean> {
  const places = CLIP_EXTENSIONS.map((extension) => join(realJobFolder, 'voice', `${sceneId}${extension}`));
  const found = await Promise.all(places.map((place) => somethingIsAt(place).catch(() => false)));
  return found.includes(true);
}

function cannotBeKept(file: string, reason: string): { problem: string } {
  return { problem: `Your recording ${file} ${reason}, so it could not be kept as a take and nothing was changed. Move it out of the voice folder, then try again.` };
}

async function findOwnRecordings(realJobFolder: string, sceneId: string): Promise<{ recordings: OwnRecording[] } | { problem: string }> {
  const recordings: OwnRecording[] = [];
  for (const extension of CLIP_EXTENSIONS) {
    const file = `voice/${sceneId}${extension}`;
    if (!(await somethingIsAt(join(realJobFolder, file)))) {
      continue;
    }
    const inspected = await inspectClip(realJobFolder, sceneId, file);
    if ('issue' in inspected) {
      const reason = inspected.issue.code === 'clip_outside_job_folder' ? 'is a link that leads outside the job folder' : 'cannot be read or is too large';
      return cannotBeKept(file, reason);
    }
    recordings.push({ file, extension, ...inspected });
  }
  return { recordings };
}

// The list alone is not enough: the take's own file may have been changed or deleted since, or be a
// link to the recording in voice/, and then that recording is the only one left.
async function isKeptAlready(realJobFolder: string, recording: OwnRecording, sceneTakes: Take[]): Promise<boolean> {
  for (const take of sceneTakes.filter((one) => one.sha256 === recording.sha256)) {
    const inspected = await inspectClip(realJobFolder, take.scene_id, take.file);
    const isUnchanged = 'sha256' in inspected && inspected.sha256 === take.sha256;
    if (isUnchanged && (await lstat(join(realJobFolder, take.file))).isFile()) {
      return true;
    }
  }
  return false;
}

async function findChanged(realJobFolder: string, sceneId: string, recordings: OwnRecording[]): Promise<OwnRecording | undefined> {
  for (const recording of recordings) {
    const inspected = await inspectClip(realJobFolder, sceneId, recording.file);
    if ('issue' in inspected || inspected.sha256 !== recording.sha256) {
      return recording;
    }
  }
  return undefined;
}

// The words it was recorded for, as far as is known: those in voice.json, or else the present
// ones, as the voice command also takes a new recording.
function wordsOf(recording: OwnRecording, scene: Scene, entry: VoiceEntry | undefined): string {
  const isInVoiceFile = entry?.driver === 'files' && entry.sha256 === recording.sha256;
  return isInVoiceFile ? entry.narration_sha256 : narrationSha256(scene.narration.text);
}

// Makes a take of each of the scene's recordings in voice/ that is not one yet. Gives the files
// that may now be replaced or removed. With a problem, nothing in voice/ itself was changed.
export async function keepOwnRecordings(realJobFolder: string, scene: Scene, entry: VoiceEntry | undefined, takes: Take[], ffprobe: string): Promise<{ files: string[] } | { problem: string }> {
  const found = await findOwnRecordings(realJobFolder, scene.id);
  if ('problem' in found) {
    return found;
  }
  const sceneTakes = takes.filter((take) => take.scene_id === scene.id);
  const newTakes: NewTake[] = [];
  for (const recording of found.recordings) {
    if (await isKeptAlready(realJobFolder, recording, sceneTakes)) {
      continue;
    }
    const measured = await measureClip(recording.path, recording.file, scene.id, ffprobe);
    if ('issue' in measured) {
      const isAboutTheFile = measured.issue.code === 'clip_unreadable' || measured.issue.code === 'audio_too_long';
      return isAboutTheFile ? cannotBeKept(recording.file, 'is not sound of at most 120 seconds') : { problem: measured.issue.message };
    }
    const { path: sourcePath, sha256: sourceSha256, extension } = recording;
    newTakes.push({ sceneId: scene.id, sourcePath, sourceSha256, extension, durationMs: measured.durationMs, narrationSha256: wordsOf(recording, scene, entry), origin: 'added', maybeDamaged: measured.mayBeDamaged });
  }
  if (newTakes.length > 0) {
    const added = await addTakes(realJobFolder, newTakes);
    if ('problem' in added) {
      return added;
    }
  }
  // Looked at once more: what was kept must be what is now replaced or removed.
  const changed = await findChanged(realJobFolder, scene.id, found.recordings);
  return changed === undefined ? { files: found.recordings.map((recording) => recording.file) } : changedMeanwhile(changed.file);
}
