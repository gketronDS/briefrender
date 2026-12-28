// Looks at a job folder before anything is paid for: which scenes use a person's own recording,
// which already have a paid clip, and which would have to be sent. It writes nothing and sends
// nothing, and it finds every problem that can be found for free.
import { realpath } from 'node:fs/promises';
import { MAX_SCENE_AUDIO_MS } from '../../../../../packages/contracts/src/render-manifest.ts';
import type { Scene, VideoPlan } from '../../../../../packages/contracts/src/video-plan.ts';
import { movesFitAudio } from '../../../../../packages/render/src/scene-timing.ts';
import { filesDriver } from '../files-driver.ts';
import { ffprobeProblem } from '../measure-clip.ts';
import { findRecordingsForOtherWords } from '../other-words.ts';
import { checkPlan, earlierEntries, sceneEntry } from '../produce-voice.ts';
import type { ClipWork } from '../produce-voice.ts';
import type { VoiceDriver } from '../voice-driver.ts';
import { hasNarration } from '../voice-file.ts';
import type { VoiceEntry } from '../voice-file.ts';
import * as issues from '../voice-issues.ts';
import type { VoiceIssue } from '../voice-issues.ts';
import { billedCharacters } from './prices.ts';
import { savedClipDriver, spokenText, wasEdited } from './saved-clips.ts';

// At 15 characters a second, an ordinary pace, this is 120 seconds: the most one scene may last.
// A longer clip would be paid for and then refused.
export const MAX_SPOKEN_CHARACTERS = 1_800;

export interface SceneToSend {
  scene: Scene;
  text: string;
  characters: number;
}

export interface VoiceSurvey {
  work: ClipWork;
  // Every scene with narration, in the order of the plan.
  narrated: Scene[];
  // What voice.json will hold for the scenes that need nothing sent, by scene id.
  entries: Map<string, VoiceEntry>;
  toSend: SceneToSend[];
  // Those of `entries` whose paid audio a person edited.
  editedClips: VoiceEntry[];
  // The clips that the present voice.json names.
  earlierFiles: string[];
}

export interface SurveyRequest {
  jobFolder: string;
  plan: VideoPlan;
  voice: string;
  model: string;
  ffprobe: string;
}

// The driver for a scene that needs nothing sent, null for one that does, or the problem.
async function freeDriver(scene: Scene, before: VoiceEntry | undefined, saved: VoiceDriver, realJobFolder: string): Promise<VoiceDriver | null | { issue: VoiceIssue }> {
  const request = { sceneId: scene.id, narration: scene.narration.text, plannedSeconds: scene.duration, realJobFolder };
  const recording = await filesDriver().produce(request);
  if (recording.status === 'ready') {
    return filesDriver();
  }
  // Anything but "none supplied" (two takes, a type that cannot be read) is for the person to
  // settle: their recording is never passed over for a made voice.
  if (recording.issue.code !== 'clip_not_supplied') {
    return { issue: recording.issue };
  }
  if (before?.driver === 'files') {
    return { issue: issues.ownRecordingMissing(scene.id, before.file) };
  }
  return (await saved.produce(request)).status === 'ready' ? saved : null;
}

function problemWithSending({ scene, characters }: SceneToSend): VoiceIssue | null {
  if (characters > MAX_SPOKEN_CHARACTERS) {
    return issues.narrationTooLongToSpeak(scene.id, characters, MAX_SPOKEN_CHARACTERS);
  }
  // The clip's length is not known yet, so the shortest and the longest are tried.
  const movesFit = movesFitAudio(scene, 1) && movesFitAudio(scene, MAX_SCENE_AUDIO_MS);
  return movesFit ? null : issues.movesDoNotFit(scene.id);
}

export async function surveyVoice(request: SurveyRequest): Promise<{ survey: VoiceSurvey } | { issues: VoiceIssue[] }> {
  const narrated = request.plan.scenes.filter(hasNarration);
  const planIssues = checkPlan(request.plan, narrated);
  if (planIssues.length > 0) {
    return { issues: planIssues };
  }
  // Without a working ffprobe a clip could be paid for and then not be measured.
  const ffprobeIssue = await ffprobeProblem(request.ffprobe);
  if (ffprobeIssue !== null) {
    return { issues: [ffprobeIssue] };
  }

  const work: ClipWork = { realJobFolder: await realpath(request.jobFolder), ffprobe: request.ffprobe, madeFiles: [] };
  const earlier = await earlierEntries(request.jobFolder);
  const saved = savedClipDriver(request.voice, request.model);
  const entries = new Map<string, VoiceEntry>();
  const toSend: SceneToSend[] = [];
  const editedClips: VoiceEntry[] = [];
  const found: VoiceIssue[] = await findRecordingsForOtherWords(work.realJobFolder, request.plan);
  for (const scene of narrated) {
    const before = earlier.get(scene.id);
    const driver = await freeDriver(scene, before, saved, work.realJobFolder);
    if (driver === null) {
      const text = spokenText(scene.narration.text);
      const candidate = { scene, text, characters: billedCharacters(text) };
      const problem = problemWithSending(candidate);
      toSend.push(candidate);
      if (problem !== null) {
        found.push(problem);
      }
      continue;
    }
    const result = 'issue' in driver ? driver : await sceneEntry(scene, before, driver, work);
    if ('issue' in result) {
      found.push(result.issue);
    } else {
      entries.set(scene.id, result.entry);
      if (await wasEdited(work.realJobFolder, result.entry)) {
        editedClips.push(result.entry);
      }
    }
  }
  const earlierFiles = [...earlier.values()].map((entry) => entry.file);
  return found.length > 0 ? { issues: found } : { survey: { work, narrated, entries, toSend, editedClips, earlierFiles } };
}

// For a run of the files driver: a scene with no recording keeps the clip that was paid for it,
// as long as its narration is the same. So one recording can replace one paid scene.
export async function driversForPaidScenes(jobFolder: string, plan: VideoPlan): Promise<Map<string, VoiceDriver>> {
  const realJobFolder = await realpath(jobFolder);
  const earlier = await earlierEntries(jobFolder);
  const drivers = new Map<string, VoiceDriver>();
  for (const scene of plan.scenes) {
    const before = earlier.get(scene.id);
    if (before?.driver !== 'elevenlabs' || before.voice === null || before.model === undefined) {
      continue;
    }
    const saved = savedClipDriver(before.voice, before.model);
    if ((await freeDriver(scene, before, saved, realJobFolder)) === saved) {
      drivers.set(scene.id, saved);
    }
  }
  return drivers;
}
