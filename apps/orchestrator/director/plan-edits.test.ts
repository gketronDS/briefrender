// The rules the reference has no recorded case for: the two extensions, the ids an op may
// name, and hostile input. The reference's own rules are in plan-edits.reference.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { FIXTURE_DECK_NAMES } from '../../media-executor/src/testing/fixture-decks.ts';
import { buildFocusOrder } from './assemble.ts';
import { elementEvidence, findDeckElement } from './deck-evidence.ts';
import { applyPlanEdits } from './plan-edits.ts';
import type { PlanEditResult } from './plan-edits.ts';
import { pythonSum } from './python-text.ts';
import { REFERENCE_SCENARIOS, readInputDeck, readReferenceRun } from './testing/reference-runs.ts';

// Slide unit_2 has a heading (el_2_1), a picture (el_2_2) and a table (el_2_3); the plan's
// scene scn_02 shows it and features the table.
const deck = await readInputDeck('basic-shapes');
const plan = parseVideoPlan((await readReferenceRun('basic-shapes', 'standard')).video_plan);

function replace(path: string, value: unknown) {
  return { op: 'replace', path, value };
}

async function edit(ops: unknown[], options: { reassemble?: boolean; plan?: VideoPlan; deck?: Deck } = {}): Promise<PlanEditResult> {
  const startPlan = options.plan ?? plan;
  const edits = { base_revision: startPlan.revision, ops };
  return applyPlanEdits(startPlan, options.deck ?? deck, edits, { reassemble: options.reassemble ?? false });
}

function editedPlan(result: PlanEditResult): VideoPlan {
  assert.equal(result.status, 'edited', JSON.stringify(result));
  return result.plan;
}

function issueCodes(result: PlanEditResult): string[] {
  assert.equal(result.status, 'refused');
  return result.issues.map((issue) => issue.code);
}

function sceneOf(somePlan: VideoPlan, sceneId: string): Scene {
  const scene = somePlan.scenes.find((candidate) => candidate.id === sceneId);
  assert.ok(scene);
  return scene;
}

// ── Featured elements and evidence ───────────────────────────────────────────

const FEATURE_THE_HEADING = [replace('/scenes/scn_02/element_ids', ['el_2_1']), replace('/scenes/scn_02/narration/evidence_refs', ['el_2_1:text:0'])];

test('a scene can feature another element of its slide and cite its evidence', async () => {
  const edited = editedPlan(await edit(FEATURE_THE_HEADING));
  const scene = sceneOf(edited, 'scn_02');
  assert.deepEqual(scene.element_ids, ['el_2_1']);
  assert.deepEqual(scene.narration.evidence_refs, ['el_2_1:text:0']);
  // Without reassembly the camera and the timing stay.
  assert.deepEqual(scene.focus_order, sceneOf(plan, 'scn_02').focus_order);
  // The plan stays self-contained: the new element is copied in, the old one kept.
  assert.deepEqual(Object.keys(edited.elements), ['el_2_3', 'el_2_1']);
  assert.equal(edited.elements.el_2_1?.evidence[0]?.text, 'Quarterly results');
  assert.deepEqual(edited.elements.el_2_3, plan.elements.el_2_3);
});

test('featured elements must be on the slide the scene shows, once each', async () => {
  const cases: [string[], string][] = [
    [['el_1_1'], 'unknown_element'],
    [['nope'], 'unknown_element'],
    [['__proto__'], 'unknown_element'],
    [['constructor'], 'unknown_element'],
    [['el_2_3', 'el_2_3'], 'value_invalid'],
  ];
  for (const [elementIds, code] of cases) {
    assert.deepEqual(issueCodes(await edit([replace('/scenes/scn_02/element_ids', elementIds)])), [code], elementIds.join());
  }
});

test('an element the slide lists but the deck does not have is refused', async () => {
  const units = deck.units.map((unit) => ({ ...unit, element_ids: [...unit.element_ids, 'constructor'] }));
  const result = await edit([replace('/scenes/scn_02/element_ids', ['constructor'])], { deck: { ...deck, units } });
  assert.deepEqual(issueCodes(result), ['unknown_element']);
});

test('a scene may cite only evidence of its featured elements', async () => {
  const notFeatured = await edit([replace('/scenes/scn_02/narration/evidence_refs', ['el_2_1:text:0', 'x', 'x', 'y'])]);
  assert.equal(notFeatured.status, 'refused');
  assert.deepEqual(
    notFeatured.issues.map((issue) => issue.message),
    ['Scene "scn_02" cites evidence "el_2_1:text:0" (and 2 more), which none of its featured elements has; replace its narration/evidence_refs or its element_ids.'],
  );
  // The old citations no longer fit the new element.
  assert.deepEqual(issueCodes(await edit([replace('/scenes/scn_02/element_ids', ['el_2_1'])])), ['unknown_evidence']);
});

test('a camera move may target only an element of the deck', async () => {
  const move = { kind: 'zoom_in', element_id: 'nope', start: 0, duration: 1 };
  assert.deepEqual(issueCodes(await edit([replace('/scenes/scn_02/focus_order', [move, move])])), ['unknown_element']);
});

test('the evidence worked out with no model is the evidence the reference recorded', async () => {
  for (const deckName of FIXTURE_DECK_NAMES) {
    const inputDeck = await readInputDeck(deckName);
    for (const scenario of REFERENCE_SCENARIOS) {
      const recordedPlan = parseVideoPlan((await readReferenceRun(deckName, scenario)).video_plan);
      for (const recorded of Object.values(recordedPlan.elements)) {
        const element = findDeckElement(inputDeck, recorded.id);
        assert.ok(element);
        assert.deepEqual(await elementEvidence(inputDeck, element), recorded.evidence, `${deckName} ${recorded.id}`);
      }
      // So every citation in a recorded plan is accepted as it stands.
      const sameRefs = recordedPlan.scenes.map((scene) => replace(`/scenes/${scene.id}/narration/evidence_refs`, scene.narration.evidence_refs));
      const result = await applyPlanEdits(recordedPlan, inputDeck, { base_revision: 0, ops: sameRefs }, { reassemble: false });
      assert.deepEqual(editedPlan(result), { ...recordedPlan, revision: 1 });
    }
  }
});

test('a chart whose data cannot be read has no evidence', async () => {
  const table = findDeckElement(deck, 'el_2_3');
  assert.ok(table);
  assert.deepEqual(await elementEvidence(deck, { ...table, kind: 'chart', native_chart: null }), []);
});

// ── Reassembly ───────────────────────────────────────────────────────────────

test('reassembly gives a changed scene the planner\'s duration and camera moves', async () => {
  const text = Array.from({ length: 26 }, () => 'word').join(' ');
  const ops = [...FEATURE_THE_HEADING, replace('/scenes/scn_02/narration/text', text)];
  const result = await edit(ops, { reassemble: true });
  const edited = editedPlan(result);
  assert.deepEqual(result.status === 'edited' && result.reassembledSceneIds, ['scn_02']);

  const scene = sceneOf(edited, 'scn_02');
  const heading = findDeckElement(deck, 'el_2_1');
  assert.ok(heading);
  assert.equal(scene.duration, 10); // 26 words at 2.6 words a second
  assert.deepEqual(scene.focus_order, buildFocusOrder([heading], 10));
  assert.deepEqual(sceneOf(edited, 'scn_01'), sceneOf(plan, 'scn_01'));
  assert.equal(edited.total_duration, pythonSum(edited.scenes.map((each) => each.duration)));
});

test('restoring the narration and reassembling gives back the plan the reference assembled', async () => {
  const originalOps = plan.scenes.map((scene) => replace(`/scenes/${scene.id}/narration/text`, scene.narration.text));
  const changedOps = originalOps.map((op) => ({ ...op, value: 'Something else.' }));
  const changed = editedPlan(await edit(changedOps, { reassemble: true }));
  assert.equal(changed.total_duration, 6); // three scenes at the 2 second floor
  const restored = editedPlan(await edit(originalOps, { plan: changed, reassemble: true }));
  assert.deepEqual(restored, { ...plan, revision: 2 });
});

test('reassembly keeps the timing or camera moves an op sets', async () => {
  const text = replace('/scenes/scn_02/narration/text', 'Short.');
  const withDuration = editedPlan(await edit([text, replace('/scenes/scn_02/duration', 20)], { reassemble: true }));
  assert.equal(sceneOf(withDuration, 'scn_02').duration, 20);
  assert.deepEqual(sceneOf(withDuration, 'scn_02').focus_order, sceneOf(plan, 'scn_02').focus_order);
  assert.equal(withDuration.total_duration, pythonSum(withDuration.scenes.map((scene) => scene.duration)));

  const withMoves = editedPlan(await edit([text, replace('/scenes/scn_02/focus_order', [])], { reassemble: true }));
  assert.deepEqual(sceneOf(withMoves, 'scn_02').focus_order, []);
  assert.equal(sceneOf(withMoves, 'scn_02').duration, sceneOf(plan, 'scn_02').duration);
});

test('reassembly leaves alone a scene whose text and elements did not really change', async () => {
  const handTimed = { ...plan, scenes: plan.scenes.map((scene) => ({ ...scene, duration: 9, focus_order: [] })) };
  const sameText = replace('/scenes/scn_02/narration/text', sceneOf(plan, 'scn_02').narration.text);
  const sameElements = replace('/scenes/scn_02/element_ids', ['el_2_3']);
  const result = await edit([sameText, sameElements, replace('/outline', 'New.')], { plan: handTimed, reassemble: true });
  assert.deepEqual(result.status === 'edited' && result.reassembledSceneIds, []);
  assert.deepEqual(editedPlan(result).scenes, handTimed.scenes);
  assert.equal(editedPlan(result).total_duration, 27);
});

test('reassembly shortens a scene as the planner does when the video would pass 300 seconds', async () => {
  const longText = Array.from({ length: 200 }, () => 'word').join(' ');
  const baseScene = sceneOf(plan, 'scn_02');
  const scenes = Array.from({ length: 10 }, (_, index) => ({ ...baseScene, id: `scn_${index}`, narration: { ...baseScene.narration, text: longText } }));
  const longPlan = { ...plan, scenes };
  const edited = editedPlan(await edit([replace('/scenes/scn_3/narration/text', `${longText} more`)], { plan: longPlan, reassemble: true }));
  assert.equal(sceneOf(edited, 'scn_3').duration, 45 * (300 / 450));
  // The text itself is never cut: it is the editor's.
  assert.equal(sceneOf(edited, 'scn_3').narration.text, `${longText} more`);
});

test('reassembly refuses a scene that already featured an element the deck does not have', async () => {
  const scenes = plan.scenes.map((scene) => ({ ...scene, element_ids: ['gone'] }));
  const result = await edit([replace('/scenes/scn_02/narration/text', 'New.')], { plan: { ...plan, scenes }, reassemble: true });
  assert.deepEqual(issueCodes(result), ['unknown_element']);
});
