// The rules the reference has no recorded case for: the two extensions, the ids an op may
// name, and hostile input. The reference's own rules are in plan-edits.reference.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { FIXTURE_DECK_NAMES } from '../../media-executor/src/testing/fixture-decks.ts';
import { elementEvidence, findDeckElement } from './deck-evidence.ts';
import { applyPlanEdits } from './plan-edits.ts';
import type { PlanEditResult } from './plan-edits.ts';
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
