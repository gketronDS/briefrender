// What presenter.json says, as the page shows it: the look of the faces, and which scene has one.
import type { Scene, VideoPlan } from '../../packages/contracts/src/video-plan.ts';
import { readPresenterFile, resolveCameraFile, sceneProblem } from '../media-executor/src/voice/presenter-file.ts';
import type { PresenterEntry } from '../media-executor/src/voice/presenter-file.ts';
import { DEFAULT_LOOK } from '../media-executor/src/voice/take-face.ts';
import { hasNarration } from '../media-executor/src/voice/voice-file.ts';
import type { VoiceEntry } from '../media-executor/src/voice/voice-file.ts';
import type { PresenterView, SceneView } from './script-types.ts';

export interface PlanFaces {
  presenter: PresenterView;
  // `audio` is the scene's entry in voice.json.
  faceOf(scene: Scene, audio: VoiceEntry | undefined): SceneView['face'];
}

// Why `render` would refuse this entry. That the file still holds the same picture is not looked at
// here: reading every camera file for every view would be slow.
async function findEntryProblem(realJobFolder: string, entry: PresenterEntry): Promise<string | null> {
  const resolved = await resolveCameraFile(realJobFolder, entry.file);
  return 'problem' in resolved ? sceneProblem(entry.scene_id, resolved.problem) : null;
}

export async function readPlanFaces(realJobFolder: string, plan: VideoPlan): Promise<PlanFaces> {
  const read = await readPresenterFile(realJobFolder);
  if (read === null || 'problem' in read) {
    return { presenter: { ...DEFAULT_LOOK, problem: read?.problem ?? null }, faceOf: () => 'none' };
  }
  const { corner, size, scenes: entries } = read.file;
  // A face for a scene that the plan no longer has is left out of the video, so it is no problem here either.
  const entriesInPlan = entries.filter((entry) => plan.scenes.some((scene) => scene.id === entry.scene_id));
  const usable = new Map<string, PresenterEntry>();
  const problems: string[] = [];
  for (const entry of entriesInPlan) {
    const problem = await findEntryProblem(realJobFolder, entry);
    if (problem === null) {
      usable.set(entry.scene_id, entry);
    } else {
      problems.push(problem);
    }
  }

  function faceOf(scene: Scene, audio: VoiceEntry | undefined): SceneView['face'] {
    const entry = usable.get(scene.id);
    if (entry === undefined) {
      return 'none';
    }
    // With any other sound the lips would not match, so `render` leaves the face out.
    const hasItsSound = hasNarration(scene) && audio?.sha256 === entry.audio_sha256;
    return hasItsSound ? 'shown' : 'other_audio';
  }
  return { presenter: { corner, size, problem: problems.length === 0 ? null : problems.join(' ') }, faceOf };
}
