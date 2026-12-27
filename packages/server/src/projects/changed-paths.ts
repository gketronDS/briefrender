// What differs between two versions, as a list of places. It compares the results, not the edit
// that was asked for: an edit can also move durations, and those changes must be listed too.
import { isDeepStrictEqual } from 'node:util';
import { SceneSchema, parseVideoPlan } from '../../../contracts/src/video-plan.ts';
import type { PreparedVersion } from './prepare-version.ts';

const NAMED_PLAN_FIELDS = ['outline', 'voice_id', 'total_duration'];
const NAMED_SCENE_FIELDS = Object.keys(SceneSchema.shape);
// `revision` is a counter that every edit raises, so it says nothing about what changed. The
// scenes are compared one by one.
const FIELDS_COMPARED_ELSEWHERE = ['revision', 'scenes'];

type JsonRecord = Record<string, unknown>;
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
  const [before, after] = comparablePlans(JSON.parse(beforeText), JSON.parse(afterText));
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

// The contract fills in what a plan leaves out, so that a value written out now, and only implied
// before, is no change. But it can have become stricter since the earlier plan was saved. That
// must not stop a save, so both plans are then compared as they were written.
function comparablePlans(beforeJson: JsonRecord, afterJson: JsonRecord): [JsonRecord, JsonRecord] {
  try {
    return [parseVideoPlan(beforeJson), parseVideoPlan(afterJson)];
  } catch {
    return [beforeJson, afterJson];
  }
}

function changedScenePaths(before: JsonRecord, after: JsonRecord): string[] {
  const beforeScenes = scenesOf(before);
  const afterScenes = scenesOf(after);
  const idsOf = (scenes: JsonRecord[]) => scenes.map((scene) => scene.id);
  if (!isDeepStrictEqual(idsOf(beforeScenes), idsOf(afterScenes))) {
    return ['/scenes'];
  }
  // The ids are the same in the same order, so scenes at the same place belong together.
  return afterScenes.flatMap((scene, index) => sceneFieldPaths(beforeScenes[index], scene));
}

// An earlier plan may hold anything here. What is not a scene becomes one without an id, which
// matches no scene of the new plan.
function scenesOf(plan: JsonRecord): JsonRecord[] {
  const scenes: unknown[] = Array.isArray(plan.scenes) ? plan.scenes : [];
  return scenes.map((scene) => (typeof scene === 'object' && scene !== null ? scene as JsonRecord : {}));
}

function sceneFieldPaths(before: JsonRecord, after: JsonRecord): string[] {
  return differingFields(before, after)
    .map((field) => (NAMED_SCENE_FIELDS.includes(field) ? `/scenes/${pathPart(String(after.id))}/${field}` : '/plan'));
}

function differingFields(before: JsonRecord, after: JsonRecord): string[] {
  const fields = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...fields].filter((field) => !isDeepStrictEqual(before[field], after[field]));
}

// A scene id may hold a slash. JSON Pointer's own escapes (RFC 6901) keep the parts apart.
// It may also hold half of a character pair, which the database would turn into U+FFFD, so that
// the path would name no scene. JSON Pointer has no escape for it, so this adds one: ~ud800. No
// other id can give the same path, because a ~ of the id itself is always written as ~0.
function pathPart(text: string): string {
  const escaped = text.replaceAll('~', '~0').replaceAll('/', '~1');
  return escaped.replace(/\p{Cs}/gu, (half) => `~u${half.charCodeAt(0).toString(16)}`);
}
