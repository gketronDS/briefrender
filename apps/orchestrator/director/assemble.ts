// The last planning stage: turn the scene groups and their narration into a VideoPlan with
// no model call, as the Python reference does (aacc dev@6b93724,
// packages/pipeline/src/pipeline/plan.py:52-222 and the assembly half of plan_deck,
// plan.py:483-531). Each scene runs as long as its narration takes to speak, clamped per
// scene and, in total, to DECK_MAX_S; the camera moves come from the featured elements' boxes.
//
// Floating-point sums and products are written in the reference's order, so the numbers in
// plan.json are bit-identical to the reference's.
//
// Not ported: the reference's pinned-window budget (compute_scene_budgets and plan_deck's
// target_duration argument), which production never uses (apps/api pipeline_factory.py:191).
import type { BBox, Deck, VisualElement } from '../../../packages/contracts/src/deck.ts';
import { VideoPlanSchema } from '../../../packages/contracts/src/video-plan.ts';
import type { CameraMove, Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { pythonRoundToInt, pythonSplitWhitespace, pythonSum } from './python-text.ts';

export const WORDS_PER_SECOND = 2.6; // speaking rate for narration budgets
export const SCENE_FLOOR_S = 2.0; // minimum scene duration
export const SCENE_CEILING_S = 45.0; // maximum scene duration (a content-rich slide can linger)
export const NARRATION_BASE_S = 8.0; // baseline speaking time every scene gets
export const NARRATION_S_PER_FEATURED = 7.0; // extra speaking time per featured element
export const DECK_MAX_S = 300.0; // hard ceiling on total video length (5 minutes)
export const PAN_DISTANCE_THRESHOLD = 0.35; // pan (rather than re-zoom) when element centres are this close
export const BBOX_PAD = 0.1; // zoom target padding, as a fraction of the element's width and height per side
export const HOLD_WEIGHT = 2.0; // a hold's share of the scene's time, relative to a transition
export const TRANSITION_WEIGHT = 1.0;

// One scene as the outline decided it: the units it covers (the first is the primary unit,
// whose picture is the scene's background) and the elements the camera visits.
export interface SceneGroup {
  unitIds: string[];
  featuredElementIds: string[];
}

// One scene's narration. `note` is the plan note the reference adds when the narration kept
// citing unknown evidence ids; null otherwise.
export interface SceneNarration {
  text: string;
  evidenceRefs: string[];
  note: string | null;
}

export interface AssemblyInput {
  deck: Deck;
  groups: SceneGroup[];
  outline: string;
  narrations: SceneNarration[];
  jobId: string;
  voiceId: string | null;
  // Its keys are elements the camera does not visit (see PlanSettings). Not in the reference.
  blockIdByPartId?: Readonly<Record<string, string>>;
}

function clamp(value: number, lowest: number, highest: number): number {
  return Math.min(highest, Math.max(lowest, value));
}

// How many elements the featured ones count as when a scene's length is planned: a chart or a
// code panel counts once, with all its parts, because it is one thing to talk about. Without
// parts this is the reference's count.
export function countForSceneLength(
  featuredElementIds: readonly string[],
  blockIdByPartId: Readonly<Record<string, string>> = {},
): number {
  // A Map, so an id such as 'constructor' is not read from Object.prototype.
  const blockIds = new Map(Object.entries(blockIdByPartId));
  const wholeElementIds = featuredElementIds.filter((elementId) => !blockIds.has(elementId));
  const blocksWithParts = new Set(featuredElementIds.flatMap((elementId) => blockIds.get(elementId) ?? []));
  // A code panel that is featured itself is already among the whole elements.
  const uncountedBlocks = [...blocksWithParts].filter((blockId) => !wholeElementIds.includes(blockId));
  return wholeElementIds.length + uncountedBlocks.length;
}

// Speaking time for one scene: a baseline plus time per featured element, clamped to
// [SCENE_FLOOR_S, SCENE_CEILING_S]. Denser scenes linger.
export function sceneTargetSeconds(featuredCount: number): number {
  const rawSeconds = NARRATION_BASE_S + NARRATION_S_PER_FEATURED * Math.max(0, featuredCount);
  return clamp(rawSeconds, SCENE_FLOOR_S, SCENE_CEILING_S);
}

// The [shortest, longest] video length the outline prompt asks for: the longest is the sum
// of the scene targets (at most DECK_MAX_S), the shortest 15 seconds or less.
// Python quirk: for no units the reference returns the integers (0, 0); JSON cannot tell
// 0 from 0.0, so 0 here is the same.
export function deriveTargetDuration(featuredCounts: number[]): [number, number] {
  const targetSeconds = featuredCounts.map((count) => sceneTargetSeconds(count));
  const longest = Math.min(DECK_MAX_S, pythonSum(targetSeconds));
  const shortest = Math.min(longest, 15.0);
  return [shortest, longest];
}

// At most `maxWords` words. Text within the budget is returned unchanged (its own spacing
// kept); longer text is cut and its words joined with single spaces, as the reference does.
export function trimToWordBudget(text: string, maxWords: number): string {
  if (maxWords <= 0) {
    return '';
  }
  const words = pythonSplitWhitespace(text);
  if (words.length <= maxWords) {
    return text;
  }
  return words.slice(0, maxWords).join(' ');
}

// The element's box grown by `pad` of its size on each side, kept inside the frame.
export function paddedBbox(bbox: BBox, pad: number = BBOX_PAD): BBox {
  const padX = bbox.w * pad;
  const padY = bbox.h * pad;
  const left = Math.max(0.0, bbox.x - padX);
  const top = Math.max(0.0, bbox.y - padY);
  const right = Math.min(1.0, bbox.x + bbox.w + padX);
  const bottom = Math.min(1.0, bbox.y + bbox.h + padY);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

// A new object each time, so no two camera moves share (and could change) one box.
function fullFrame(): BBox {
  return { x: 0.0, y: 0.0, w: 1.0, h: 1.0 };
}

function centreOf(bbox: BBox): [number, number] {
  return [bbox.x + bbox.w / 2.0, bbox.y + bbox.h / 2.0];
}

// One camera move before its timing is known.
interface MoveSpec {
  kind: string;
  elementId: string | null;
  bbox: BBox;
  weight: number;
}

// Compiles the camera moves from the element boxes, with no model: a hold on the whole
// frame, then for each element in reading order (top to bottom, then left to right) a
// zoom_in to its padded box (a pan instead when the previous element's centre is near) and
// a hold, then a final zoom_out. The moves tile `duration` exactly: each starts where the
// previous ended, and the last one ends at `duration`.
export function buildFocusOrder(elements: VisualElement[], duration: number): CameraMove[] {
  if (duration <= 0.0) {
    return [];
  }
  const specs = focusMoveSpecs(elements);
  return timedMoves(specs, duration);
}

function focusMoveSpecs(elements: VisualElement[]): MoveSpec[] {
  const specs: MoveSpec[] = [{ kind: 'hold', elementId: null, bbox: fullFrame(), weight: HOLD_WEIGHT }];
  // Sorted by (y, x) as Python sorts tuples; JavaScript's sort is stable, as Python's is.
  const readingOrder = [...elements].sort((left, right) => left.bbox.y - right.bbox.y || left.bbox.x - right.bbox.x);

  let previousCentre: [number, number] | null = null;
  for (const element of readingOrder) {
    const target = paddedBbox(element.bbox);
    const [centreX, centreY] = centreOf(element.bbox);
    let kind = 'zoom_in';
    // Math.hypot and Python's math.hypot can differ in the last bit; that matters only for
    // a distance within one rounding step of the threshold.
    if (previousCentre !== null && Math.hypot(centreX - previousCentre[0], centreY - previousCentre[1]) < PAN_DISTANCE_THRESHOLD) {
      kind = 'pan';
    }
    specs.push({ kind, elementId: element.id, bbox: target, weight: TRANSITION_WEIGHT });
    specs.push({ kind: 'hold', elementId: element.id, bbox: target, weight: HOLD_WEIGHT });
    previousCentre = [centreX, centreY];
  }
  if (readingOrder.length > 0) {
    specs.push({ kind: 'zoom_out', elementId: null, bbox: fullFrame(), weight: TRANSITION_WEIGHT });
  }
  return specs;
}

// Each move gets `duration * weight / totalWeight` (in that order, as the reference writes
// it); the last move gets whatever is left, so the moves end exactly at `duration`.
function timedMoves(specs: MoveSpec[], duration: number): CameraMove[] {
  const totalWeight = pythonSum(specs.map((spec) => spec.weight));
  const moves: CameraMove[] = [];
  let start = 0.0;
  for (const [index, spec] of specs.entries()) {
    const isLast = index === specs.length - 1;
    const moveDuration = isLast ? duration - start : (duration * spec.weight) / totalWeight;
    moves.push({ kind: spec.kind, element_id: spec.elementId, bbox: spec.bbox, start, duration: moveDuration });
    start += moveDuration;
  }
  return moves;
}

// Each scene runs as long as its narration takes to speak (words / WORDS_PER_SECOND),
// clamped to [SCENE_FLOOR_S, SCENE_CEILING_S]. When the total passes DECK_MAX_S, every
// scene is scaled down by the same factor, `d * (DECK_MAX_S / total)` as the reference writes it.
export function sceneDurations(wordCounts: number[]): number[] {
  const durations = wordCounts.map((wordCount) => clamp(wordCount / WORDS_PER_SECOND, SCENE_FLOOR_S, SCENE_CEILING_S));
  const total = pythonSum(durations);
  if (total > DECK_MAX_S && total > 0.0) {
    return durations.map((sceneDuration) => sceneDuration * (DECK_MAX_S / total));
  }
  return durations;
}

// 'scn_01', 'scn_02', ... (Python's f'scn_{i + 1:02d}': at least two digits).
export function sceneIds(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `scn_${String(index + 1).padStart(2, '0')}`);
}

// The deck's element with this id. Scene groups name only elements the deck has
// (normalizeSceneGroups checks), so a missing one is a bug in the caller.
function elementOf(deck: Deck, elementId: string): VisualElement {
  const element = Object.hasOwn(deck.elements, elementId) ? deck.elements[elementId] : undefined;
  if (element === undefined) {
    throw new Error(`the scene features ${elementId}, which is not in the deck`);
  }
  return element;
}

function unitOf(deck: Deck, unitId: string): Deck['units'][number] {
  // The last unit with this id, as the reference's {u.id: u for u in deck.units} keeps.
  const unit = deck.units.findLast((candidate) => candidate.id === unitId);
  if (unit === undefined) {
    throw new Error(`the scene covers ${unitId}, which is not in the deck`);
  }
  return unit;
}

// Builds the VideoPlan: durations from the narration lengths, each narration trimmed to its
// scene's final word budget, camera moves for the featured elements, and a copy of every
// featured element. The plan has a `notes` key only when at least one note exists.
export function assembleVideoPlan(input: AssemblyInput): VideoPlan {
  const { deck, groups, narrations } = input;
  if (narrations.length !== groups.length) {
    throw new Error(`${groups.length} scenes but ${narrations.length} narrations`);
  }
  const ids = sceneIds(groups.length);
  const wordCounts = narrations.map((narration) => pythonSplitWhitespace(narration.text).length);
  const durations = sceneDurations(wordCounts);
  const partIds = new Set(Object.keys(input.blockIdByPartId ?? {}));

  const scenes: Scene[] = groups.map((group, index) => {
    const narration = narrations[index] as SceneNarration;
    const duration = durations[index] as number;
    return buildScene(deck, ids[index] as string, group, narration, duration, partIds);
  });

  // Every featured element, keyed by id, in scene order (a repeated id keeps its first place).
  const featuredElements: Record<string, VisualElement> = {};
  for (const group of groups) {
    for (const elementId of group.featuredElementIds) {
      featuredElements[elementId] = elementOf(deck, elementId);
    }
  }

  const payload: Record<string, unknown> = {
    id: `plan_${input.jobId}`,
    job_id: input.jobId,
    deck_id: deck.id,
    scenes,
    outline: input.outline,
    voice_id: input.voiceId,
    total_duration: pythonSum(durations),
    elements: featuredElements,
  };
  const notes = narrations.map((narration) => narration.note).filter((note) => note !== null);
  if (notes.length > 0) {
    // VideoPlan has no notes field; the reference keeps them under this extra key.
    payload.notes = notes;
  }
  // The schema adds the defaults the reference's model_validate adds (schema_version,
  // revision, resolution, fact_check).
  return VideoPlanSchema.parse(payload);
}

function buildScene(
  deck: Deck,
  sceneId: string,
  group: SceneGroup,
  narration: SceneNarration,
  duration: number,
  partIds: ReadonlySet<string>,
): Scene {
  const budgetWords = pythonRoundToInt(duration * WORDS_PER_SECOND);
  // Parts are small, and a chart's are spread over the slide, so visiting each one would hide
  // the others. A slide with nothing else to visit is held in full frame.
  const visitedIds = group.featuredElementIds.filter((elementId) => !partIds.has(elementId));
  const visited = visitedIds.map((elementId) => elementOf(deck, elementId));
  const primaryUnit = unitOf(deck, group.unitIds[0] as string);
  return {
    id: sceneId,
    source_unit_id: primaryUnit.id,
    background: primaryUnit.background,
    element_ids: group.featuredElementIds,
    narration: {
      text: trimToWordBudget(narration.text, budgetWords),
      evidence_refs: narration.evidenceRefs,
      // Measured after speech synthesis (a later step); unknown here.
      duration: null,
      audio: null,
    },
    focus_order: buildFocusOrder(visited, duration),
    duration,
  };
}
