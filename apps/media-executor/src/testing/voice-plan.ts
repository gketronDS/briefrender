// A small plan for the voice tests: scenes with a narration and a planned length, nothing else.
import { parseVideoPlan } from '../../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../../packages/contracts/src/video-plan.ts';

export function voicePlan(scenes: { id: string; text: string; duration?: number }[]): VideoPlan {
  return parseVideoPlan({
    id: 'plan_voice',
    job_id: 'job_voice',
    deck_id: 'deck_voice',
    total_duration: 0,
    scenes: scenes.map((scene) => ({ id: scene.id, source_unit_id: 'unit_1', narration: { text: scene.text }, duration: scene.duration ?? 2 })),
  });
}
