// The voice step: for every scene with narration, make or find its audio with one driver,
// measure it, and record it in voice.json. A scene whose audio is still right is left alone.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_SCENE_AUDIO_MS } from '../../../../packages/contracts/src/render-manifest.ts';
import type { Scene, VideoPlan } from '../../../../packages/contracts/src/video-plan.ts';
import { MAX_SCENES } from '../../../../packages/render/src/render-issues.ts';
import { movesFitAudio } from '../../../../packages/render/src/scene-timing.ts';
import { writeFileAtomically } from '../job-files.ts';
import { removeUnusedClips } from './generated-clips.ts';
import { measureClip } from './measure-clip.ts';
import type { VoiceClipResult, VoiceDriver } from './voice-driver.ts';
import { hasNarration, inspectClip, narrationSha256, readVoiceEntries, VOICE_FILE, voiceFileText } from './voice-file.ts';
import type { VoiceEntry } from './voice-file.ts';
import * as issues from './voice-issues.ts';
import type { VoiceIssue } from './voice-issues.ts';

export interface VoiceRun {
  jobFolder: string;
  plan: VideoPlan;
  driver: VoiceDriver;
  // Scenes that keep another voice than `driver`, by scene id.
  sceneDrivers?: ReadonlyMap<string, VoiceDriver>;
  // The ffprobe program; looked up on PATH when left out.
  ffprobe?: string;
}

export type VoiceRunResult =
  | { status: 'written'; entries: VoiceEntry[]; madeCount: number; keptCount: number }
  | { status: 'refused'; issues: VoiceIssue[] };

// A scene id becomes a file name, so it may hold only characters that are safe in one.
export const FILE_NAME_ID = /^[A-Za-z0-9_-]{1,100}$/;

// Whether files can be named after this scene. Compared in lower case: on a Mac, A.wav and a.wav
// are the same file, so two scenes would share their recordings.
export function canNameFiles(scene: Scene, plan: VideoPlan): boolean {
  const sameName = plan.scenes.filter((other) => other.id.toLowerCase() === scene.id.toLowerCase());
  return FILE_NAME_ID.test(scene.id) && sameName.length === 1;
}

// Problems of the plan as a whole, found before any audio is made.
export function checkPlan(plan: VideoPlan, narrated: Scene[]): VoiceIssue[] {
  if (plan.scenes.length > MAX_SCENES) {
    return [issues.tooManyScenes(plan.scenes.length)];
  }
  if (narrated.length === 0) {
    return [issues.noNarration()];
  }
  // Compared in lower case: on a Mac, A.wav and a.wav are the same file.
  const namesUsed = new Set<string>();
  const found: VoiceIssue[] = [];
  for (const scene of narrated) {
    const name = scene.id.toLowerCase();
    if (!FILE_NAME_ID.test(scene.id) || namesUsed.has(name)) {
      found.push(issues.sceneIdUnusable(scene.id));
    }
    namesUsed.add(name);
  }
  return found;
}

// The entries of an earlier run, by scene id. A voice.json that cannot be used counts as none:
// this command is what replaces it.
export async function earlierEntries(jobFolder: string): Promise<Map<string, VoiceEntry>> {
  const read = await readVoiceEntries(jobFolder);
  const entries = read !== null && 'entries' in read ? read.entries : [];
  return new Map(entries.map((entry) => [entry.scene_id, entry]));
}

async function isStillRight(entry: VoiceEntry, scene: Scene, driver: VoiceDriver, realJobFolder: string): Promise<boolean> {
  const sameSource = entry.narration_sha256 === narrationSha256(scene.narration.text) && entry.driver === driver.name && entry.voice === driver.voice && entry.model === driver.model;
  // render refuses such a length, so keeping it would send the user back here for ever.
  const lengthIsUsable = entry.duration_ms <= MAX_SCENE_AUDIO_MS;
  if (!sameSource || !lengthIsUsable) {
    return false;
  }
  const inspected = await inspectClip(realJobFolder, scene.id, entry.file);
  return 'sha256' in inspected && inspected.sha256 === entry.sha256;
}

function askDriver(scene: Scene, driver: VoiceDriver, realJobFolder: string): Promise<VoiceClipResult> {
  return driver.produce({ sceneId: scene.id, narration: scene.narration.text, plannedSeconds: scene.duration, realJobFolder });
}

// The entry of a scene that can be left alone, null when its audio must be made or measured
// again, or the driver's refusal.
async function keptEntry(before: VoiceEntry | undefined, scene: Scene, driver: VoiceDriver, realJobFolder: string): Promise<{ entry: VoiceEntry } | { issue: VoiceIssue } | null> {
  if (before === undefined || !(await isStillRight(before, scene, driver, realJobFolder))) {
    return null;
  }
  if (driver.findsExistingFile) {
    const looked = await askDriver(scene, driver, realJobFolder);
    if (looked.status === 'refused') {
      return { issue: looked.issue };
    }
    if (looked.file !== before.file || looked.timingFile !== before.timing_file) {
      return null;
    }
  }
  return { entry: before };
}

// Where one run works, and the files it has made so far.
export interface ClipWork {
  realJobFolder: string;
  ffprobe: string;
  madeFiles: string[];
}

// Says it in another way when the clip that cannot be measured was paid for.
function explainUnusable(issue: VoiceIssue, driver: VoiceDriver, sceneId: string, file: string): VoiceIssue {
  if (driver.name !== 'elevenlabs') {
    return issue;
  }
  switch (issue.code) {
    case 'clip_unreadable':
      return issues.paidClipUnusable(sceneId, file, 'it cannot be read as sound');
    case 'audio_too_long':
      return issues.paidClipUnusable(sceneId, file, 'it is longer than the 120 seconds one scene may have');
    case 'clip_not_measured':
      return issues.paidClipNotMeasured(issue);
    default:
      return issue;
  }
}

async function makeEntry(scene: Scene, driver: VoiceDriver, { realJobFolder, ffprobe, madeFiles }: ClipWork): Promise<{ entry: VoiceEntry } | { issue: VoiceIssue }> {
  const produced = await askDriver(scene, driver, realJobFolder);
  if (produced.status === 'refused') {
    return { issue: produced.issue };
  }
  madeFiles.push(produced.file);
  const inspected = await inspectClip(realJobFolder, scene.id, produced.file);
  if ('issue' in inspected) {
    return inspected;
  }
  const measured = await measureClip(inspected.path, produced.file, scene.id, ffprobe);
  if ('issue' in measured) {
    return { issue: explainUnusable(measured.issue, driver, scene.id, produced.file) };
  }
  const entry: VoiceEntry = {
    scene_id: scene.id,
    file: produced.file,
    sha256: inspected.sha256,
    duration_ms: measured.durationMs,
    driver: driver.name,
    voice: driver.voice,
    ...(driver.model === undefined ? {} : { model: driver.model }),
    ...(produced.timingFile === undefined ? {} : { timing_file: produced.timingFile }),
    narration_sha256: narrationSha256(scene.narration.text),
    ...(measured.mayBeDamaged ? { maybe_damaged: true as const } : {}),
  };
  return { entry };
}

// One scene's entry: the earlier one when it is still right, or else a new one.
export async function sceneEntry(scene: Scene, before: VoiceEntry | undefined, driver: VoiceDriver, work: ClipWork): Promise<{ entry: VoiceEntry; wasKept: boolean } | { issue: VoiceIssue }> {
  const kept = await keptEntry(before, scene, driver, work.realJobFolder);
  const result = kept ?? (await makeEntry(scene, driver, work));
  if ('issue' in result) {
    return result;
  }
  if (!movesFitAudio(scene, result.entry.duration_ms)) {
    return { issue: issues.movesDoNotFit(scene.id) };
  }
  return { entry: result.entry, wasKept: kept !== null };
}

// `earlierFiles` are the clips of the voice.json that this one replaces.
export async function writeVoiceFile(realJobFolder: string, entries: VoiceEntry[], earlierFiles: string[]): Promise<void> {
  await writeFileAtomically(join(realJobFolder, VOICE_FILE), voiceFileText(entries));
  await removeUnusedClips(realJobFolder, earlierFiles, entries.map((entry) => entry.file));
}

// This writes voice.json only when every scene with narration has its audio. Choosing a take
// (choose-take.ts) changes one entry, so voice.json can also lack scenes that have none yet.
export async function produceVoice(run: VoiceRun): Promise<VoiceRunResult> {
  const { jobFolder, plan, driver } = run;
  const narrated = plan.scenes.filter(hasNarration);
  const planIssues = checkPlan(plan, narrated);
  if (planIssues.length > 0) {
    return { status: 'refused', issues: planIssues };
  }

  const realJobFolder = await realpath(jobFolder);
  const earlier = await earlierEntries(jobFolder);
  const entries: VoiceEntry[] = [];
  const found: VoiceIssue[] = [];
  // Files made by this run, also for a scene that is refused afterwards.
  const madeFiles: string[] = [];
  let keptCount = 0;
  for (const scene of narrated) {
    const sceneDriver = run.sceneDrivers?.get(scene.id) ?? driver;
    const result = await sceneEntry(scene, earlier.get(scene.id), sceneDriver, { realJobFolder, ffprobe: run.ffprobe ?? 'ffprobe', madeFiles });
    if ('issue' in result) {
      found.push(result.issue);
      // An issue of no one scene (a missing program) would only repeat for the others.
      if (result.issue.sceneId === null) {
        break;
      }
      continue;
    }
    entries.push(result.entry);
    if (result.wasKept) {
      keptCount += 1;
    }
  }
  const earlierFiles = [...earlier.values()].map((entry) => entry.file);
  if (found.length > 0) {
    // The earlier voice.json stays, so its files do too.
    await removeUnusedClips(realJobFolder, madeFiles, earlierFiles);
    return { status: 'refused', issues: found };
  }
  await writeVoiceFile(realJobFolder, entries, earlierFiles);
  return { status: 'written', entries, madeCount: entries.length - keptCount, keptCount };
}
