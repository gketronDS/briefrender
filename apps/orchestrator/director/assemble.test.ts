import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BBox, VisualElement } from '../../../packages/contracts/src/deck.ts';
import {
  buildFocusOrder,
  countForSceneLength,
  deriveTargetDuration,
  paddedBbox,
  sceneDurations,
  sceneIds,
  sceneTargetSeconds,
  trimToWordBudget,
} from './assemble.ts';
import { readFunctionCases } from './testing/reference-runs.ts';
import type { FunctionCase } from './testing/reference-runs.ts';

// A minimal element with the given id and position; buildFocusOrder reads only these.
function elementAt(id: string, bbox: BBox): VisualElement {
  return {
    id,
    kind: 'chart',
    bbox,
    z_order: 0,
    source_ref: {},
    content_hash: 'hash',
    raster: null,
    text: null,
    table: null,
    native_chart: null,
    analysis: null,
    evidence: [],
    featurability: null,
  };
}

// Runs the TypeScript copy of the reference function a recorded case names.
// The case shapes are in apps/orchestrator/fixtures/reference/README.md ("Case shapes").
function runCase(oneCase: FunctionCase): unknown {
  const input = oneCase.input;
  switch (oneCase.function) {
    case 'scene_target_seconds':
      return sceneTargetSeconds(input as number);
    case 'derive_target_duration':
      return deriveTargetDuration(input as number[]);
    case 'trim_to_word_budget': {
      const { text, max_words } = input as { text: string; max_words: number };
      return trimToWordBudget(text, max_words);
    }
    case 'padded_bbox':
      return paddedBbox(input as BBox);
    case 'build_focus_order': {
      const { elements, duration } = input as { elements: { id: string; bbox: BBox }[]; duration: number };
      const visualElements = elements.map((element) => elementAt(element.id, element.bbox));
      return buildFocusOrder(visualElements, duration);
    }
    default:
      throw new Error(`no TypeScript copy for ${oneCase.function}`);
  }
}

test('every recorded reference function case gives the same result', async (t) => {
  const cases = await readFunctionCases();
  const assemblyCases = cases.filter((oneCase) => oneCase.function !== '_normalize_scene_groups');
  assert.equal(assemblyCases.length, 30);
  for (const [caseIndex, oneCase] of assemblyCases.entries()) {
    await t.test(`${oneCase.function} #${caseIndex}`, () => {
      const result = JSON.parse(JSON.stringify(runCase(oneCase)));
      assert.deepStrictEqual(result, oneCase.output);
    });
  }
});

test('sceneTargetSeconds is 8, 15 and 45 for 0, 1 and 6 featured elements', () => {
  assert.equal(sceneTargetSeconds(0), 8);
  assert.equal(sceneTargetSeconds(1), 15);
  assert.equal(sceneTargetSeconds(6), 45);
});

test('deriveTargetDuration([1, 2, 4]) is [15, 73]', () => {
  assert.deepStrictEqual(deriveTargetDuration([1, 2, 4]), [15, 73]);
});

test('countForSceneLength counts a block once, with its parts', () => {
  // A chart is no element itself, so its block id names none; a code panel is the element 'code'.
  const blocks = { unit: 'a chart', value: 'a chart', language: 'code' };
  assert.equal(countForSceneLength(['A', 'B', 'C']), 3);
  assert.equal(countForSceneLength(['A', 'unit', 'value'], blocks), 2);
  assert.equal(countForSceneLength(['unit', 'value'], blocks), 1);
  assert.equal(countForSceneLength(['language', 'code'], blocks), 1);
  assert.equal(countForSceneLength(['language'], blocks), 1);
  assert.equal(countForSceneLength(['A'], blocks), 1);
  assert.equal(countForSceneLength([], blocks), 0);
  // The reference counts an id that a slide lists twice as two, and names from Object.prototype are ids.
  assert.equal(countForSceneLength(['A', 'A', 'constructor'], blocks), 3);
});

test('trimToWordBudget keeps at most the budget of words', () => {
  assert.equal(trimToWordBudget('a  b\tc', 2), 'a b');
  assert.equal(trimToWordBudget('one two', 5), 'one two');
  assert.equal(trimToWordBudget('x', 0), '');
});

test('buildFocusOrder visits elements top-left first and pans between near ones', () => {
  const elementA = elementAt('A', { x: 0.1, y: 0.1, w: 0.2, h: 0.2 });
  const elementB = elementAt('B', { x: 0.3, y: 0.1, w: 0.2, h: 0.2 });
  const elementC = elementAt('C', { x: 0.6, y: 0.7, w: 0.2, h: 0.2 });

  const moves = buildFocusOrder([elementC, elementB, elementA], 17.3);

  assert.deepStrictEqual(
    moves.map((move) => move.kind),
    ['hold', 'zoom_in', 'hold', 'pan', 'hold', 'zoom_in', 'hold', 'zoom_out'],
  );
  assert.deepStrictEqual(
    moves.map((move) => move.element_id),
    [null, 'A', 'A', 'B', 'B', 'C', 'C', null],
  );
  for (let index = 1; index < moves.length; index += 1) {
    const previous = moves[index - 1];
    const current = moves[index];
    assert.ok(previous !== undefined && current !== undefined);
    assert.equal(current.start, previous.start + previous.duration);
  }
  const lastMove = moves[moves.length - 1];
  assert.ok(lastMove !== undefined);
  assert.equal(lastMove.start + lastMove.duration, 17.3);
});

test('buildFocusOrder with duration 0 is []', () => {
  const element = elementAt('A', { x: 0.1, y: 0.1, w: 0.2, h: 0.2 });
  assert.deepStrictEqual(buildFocusOrder([element], 0), []);
});

test('buildFocusOrder with no elements is one hold on the full frame', () => {
  const moves = buildFocusOrder([], 6);
  assert.deepStrictEqual(moves, [
    { kind: 'hold', element_id: null, bbox: { x: 0, y: 0, w: 1, h: 1 }, start: 0, duration: 6 },
  ]);
});

test('sceneDurations clamps to 2 and 45 seconds and scales a deck over 300 seconds', () => {
  assert.deepStrictEqual(sceneDurations([0]), [2]);
  assert.deepStrictEqual(sceneDurations([26]), [10]);

  const longDeck = sceneDurations(Array.from({ length: 8 }, () => 130));
  assert.equal(longDeck.length, 8);
  assert.ok(longDeck.every((duration) => duration === longDeck[0]));
  const total = longDeck.reduce((sum, duration) => sum + duration, 0);
  assert.ok(Math.abs(total - 300) < 1e-9);
});

test("sceneIds(3) is ['scn_01', 'scn_02', 'scn_03']", () => {
  assert.deepStrictEqual(sceneIds(3), ['scn_01', 'scn_02', 'scn_03']);
});
