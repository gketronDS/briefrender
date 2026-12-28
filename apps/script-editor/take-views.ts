// The takes of each scene, as the page lists them.
import type { Scene, VideoPlan } from '../../packages/contracts/src/video-plan.ts';
import { resolveJobFile } from '../media-executor/src/job-files.ts';
import { hasOwnRecording } from '../media-executor/src/voice/own-recordings.ts';
import { canNameFiles } from '../media-executor/src/voice/produce-voice.ts';
import { isTakeOfOtherWords, readTakes } from '../media-executor/src/voice/takes.ts';
import type { Take } from '../media-executor/src/voice/takes.ts';
import { hasNarration, inspectClip, narrationSha256 } from '../media-executor/src/voice/voice-file.ts';
import type { VoiceEntry } from '../media-executor/src/voice/voice-file.ts';
import type { JobFileList } from './job-file-list.ts';
import type { TakeView } from './script-types.ts';

export function canRecord(scene: Scene, plan: VideoPlan): boolean {
  return hasNarration(scene) && canNameFiles(scene, plan);
}

// The hash of the scene's own recording, or null when it uses none. `isChecked` says that the file
// was found to be the one in voice.json already; it is not known when the words have changed.
async function usedRecording(realJobFolder: string, entry: VoiceEntry | undefined, isChecked: boolean): Promise<string | null> {
  if (entry?.driver !== 'files') {
    return null;
  }
  if (isChecked) {
    return entry.sha256;
  }
  const inspected = await inspectClip(realJobFolder, entry.scene_id, entry.file);
  return 'sha256' in inspected && inspected.sha256 === entry.sha256 ? entry.sha256 : null;
}

// Also when voice.json has other audio for the scene, such as silence: the next voice run would take
// the recording that lies in voice/, so the page must offer to take it off.
export async function usesRecording(realJobFolder: string, scene: Scene, plan: VideoPlan, entry: VoiceEntry | undefined): Promise<boolean> {
  return entry?.driver === 'files' || (canNameFiles(scene, plan) && (await hasOwnRecording(realJobFolder, scene.id)));
}

export interface PlanTakes {
  // Set when takes.json cannot be used; no scene then has takes to show.
  problem: string | null;
  takesOf(scene: Scene, entry: VoiceEntry | undefined, isChecked: boolean): Promise<TakeView[]>;
  // Whether the recording with this hash is a take that was made only for other words.
  isOfOtherWords(scene: Scene, sha256: string): boolean;
}

// A take whose file is gone is left out. Its content is checked only when it is used: reading
// every recording for every view would be slow.
export async function readPlanTakes(realJobFolder: string, files: JobFileList): Promise<PlanTakes> {
  const read = await readTakes(realJobFolder);
  const takes = 'takes' in read ? read.takes : [];
  const problem = 'problem' in read ? read.problem : null;

  async function addressOf(take: Take): Promise<string | null> {
    const isThere = typeof (await resolveJobFile(realJobFolder, take.file)) !== 'string';
    return isThere ? files.addClip(take.file, take.sha256) : null;
  }

  async function videoOf(take: Take): Promise<TakeView['video']> {
    if (take.video === undefined) {
      return null;
    }
    const { file, sha256, width_px: width, height_px: height } = take.video;
    const isThere = typeof (await resolveJobFile(realJobFolder, file)) !== 'string';
    const url = isThere ? files.addCameraVideo(file, sha256) : null;
    return url === null ? null : { url, width, height };
  }

  async function takesOf(scene: Scene, entry: VoiceEntry | undefined, isChecked: boolean): Promise<TakeView[]> {
    const newestFirst = takes.filter((take) => take.scene_id === scene.id).sort((one, other) => other.number - one.number);
    if (newestFirst.length === 0) {
      return [];
    }
    const usedSha256 = await usedRecording(realJobFolder, entry, isChecked);
    const words = narrationSha256(scene.narration.text);
    const views: TakeView[] = [];
    for (const take of newestFirst) {
      const url = await addressOf(take);
      if (url === null) {
        continue;
      }
      // Two takes can hold the same sound; only one of them is shown as used.
      const inUse = take.sha256 === usedSha256 && !views.some((view) => view.inUse);
      views.push({ number: take.number, url, seconds: take.duration_ms / 1000, inUse, forTheseWords: take.narration_sha256 === words, origin: take.origin, video: await videoOf(take) });
    }
    return views;
  }
  function isOfOtherWords(scene: Scene, sha256: string): boolean {
    return isTakeOfOtherWords(takes, scene.id, scene.narration.text, sha256);
  }
  return { problem, takesOf, isOfOtherWords };
}
