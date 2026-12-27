// What differs between two versions, as a list of places. It compares the results, not the edit
// that was asked for: an edit can also move durations, and those changes must be listed too.
import { isDeepStrictEqual } from 'node:util';
import { SceneSchema, parseVideoPlan } from '../../../contracts/src/video-plan.ts';
import type { Scene, VideoPlan } from '../../../contracts/src/video-plan.ts';
import type { PreparedVersion } from './prepare-version.ts';

const NAMED_PLAN_FIELDS = ['outline', 'voice_id', 'total_duration'];
const NAMED_SCENE_FIELDS = Object.keys(SceneSchema.shape);
// `revision` is a counter that every edit raises, so it says nothing about what changed. The
// scenes are compared one by one.
const FIELDS_COMPARED_ELSEWHERE = ['revision', 'scenes'];

type ComparedTexts = Pick<PreparedVersion, 'deckSha256' | 'planText'>;

// Sorted, each place once. Version 1 has nothing before it, so its list is empty.
export function changedPaths(before: ComparedTexts | null, after: ComparedTexts): string[] {
  if (before === null) {
    return [];
  }
  const deckPaths = before.deckSha256 === after.deckSha256 ? [] : ['/deck'];
  return [...deckPaths, ...changedPlanPaths(before.planText, after.planText)].sort();
}

function changedPlanPaths(beforeText: string | null, afterText: string | null): string[] {
  if (beforeText === afterText) {
    return [];
  }
  if (beforeText === null || afterText === null) {
    return ['/plan'];
  }
  const before = parseVideoPlan(JSON.parse(beforeText));
  const after = parseVideoPlan(JSON.parse(afterText));
  if (before.deck_id !== after.deck_id) {
    return ['/plan'];
  }
  const planPaths = differingFields(before, after)
    .filter((field) => !FIELDS_COMPARED_ELSEWHERE.includes(field))
    .map((field) => (NAMED_PLAN_FIELDS.includes(field) ? `/${field}` : '/plan'));
  const paths = new Set([...planPaths, ...changedScenePaths(before, after)]);
  // The texts differ, so something did change, if only the order of the keys.
  return paths.size === 0 ? ['/plan'] : [...paths];
}

function changedScenePaths(before: VideoPlan, after: VideoPlan): string[] {
  const idsOf = (plan: VideoPlan) => plan.scenes.map((scene) => scene.id);
  if (!isDeepStrictEqual(idsOf(before), idsOf(after))) {
    return ['/scenes'];
  }
  // The ids are the same in the same order, so scenes at the same place belong together.
  return after.scenes.flatMap((scene, index) => sceneFieldPaths(before.scenes[index], scene));
}

function sceneFieldPaths(before: Scene, after: Scene): string[] {
  return differingFields(before, after)
    .map((field) => (NAMED_SCENE_FIELDS.includes(field) ? `/scenes/${pathPart(after.id)}/${field}` : '/plan'));
}

function differingFields(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const fields = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...fields].filter((field) => !isDeepStrictEqual(before[field], after[field]));
}

// A scene id may hold a slash. JSON Pointer's own escapes (RFC 6901) keep the parts apart.
function pathPart(text: string): string {
  return text.replaceAll('~', '~0').replaceAll('/', '~1');
}
