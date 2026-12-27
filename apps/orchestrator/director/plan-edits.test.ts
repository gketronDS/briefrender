// The rules the reference has no recorded case for: the two extensions, the ids an op may
// name, and hostile input. The reference's own rules are in plan-edits.reference.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { compileManifest } from '../../../packages/render/src/compile-manifest.ts';
import { loadCaptionFontMetrics } from '../../../packages/render/src/font-metrics.ts';
import { FIXTURE_DECK_NAMES } from '../../media-executor/src/testing/fixture-decks.ts';
import { buildFocusOrder, paddedBbox } from './assemble.ts';
import { elementEvidence, findDeckElement } from './deck-evidence.ts';
import { applyPlanEdits } from './plan-edits.ts';
import type { PlanEditResult } from './plan-edits.ts';
import { planFingerprint } from './plan-fingerprint.ts';
import { pythonSum } from './python-text.ts';
import { REFERENCE_SCENARIOS, readInputDeck, readReferenceRun } from './testing/reference-runs.ts';

// Slide unit_2 has a heading (el_2_1), a picture (el_2_2) and a table (el_2_3); the plan's
// scene scn_02 shows it and features the table.
const deck = await readInputDeck('basic-shapes');
const plan = parseVideoPlan((await readReferenceRun('basic-shapes', 'standard')).video_plan);

function replace(path: string, value: unknown) {
  return { op: 'replace', path, value };
}

// The two values that tie an edit to one plan.
function baseOf(somePlan: VideoPlan) {
  return { base_revision: somePlan.revision, base_fingerprint: planFingerprint(somePlan) };
}

async function edit(ops: unknown[], options: { reassemble?: boolean; plan?: VideoPlan; deck?: Deck } = {}): Promise<PlanEditResult> {
  const startPlan = options.plan ?? plan;
  const edits = { ...baseOf(startPlan), ops };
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

function moveTo(elementId: string) {
  return [replace('/scenes/scn_02/focus_order', [{ kind: 'zoom_in', element_id: elementId, start: 0, duration: 2 }])];
}

test('a camera move that names an element but has no box gets the box of the element', async () => {
  const picture = findDeckElement(deck, 'el_2_2');
  assert.ok(picture);
  const [move] = sceneOf(editedPlan(await edit(moveTo('el_2_2'))), 'scn_02').focus_order;
  assert.deepEqual(move, { kind: 'zoom_in', element_id: 'el_2_2', bbox: paddedBbox(picture.bbox), start: 0, duration: 2 });

  // A box that is given wins, and a move that names no element stays without one.
  const bbox = { x: 0.2, y: 0.2, w: 0.1, h: 0.1 };
  const moves = [
    { kind: 'pan', element_id: 'el_2_2', bbox, start: 0, duration: 1 },
    { kind: 'zoom_out', element_id: null, bbox: null, start: 1, duration: 1 },
  ];
  const kept = editedPlan(await edit([replace('/scenes/scn_02/focus_order', moves)]));
  assert.deepEqual(sceneOf(kept, 'scn_02').focus_order, moves);
});

test('a camera move with no box is refused when its element cannot give one', async () => {
  assert.deepEqual(issueCodes(await edit(moveTo('nope'))), ['unknown_element']);
  // On another slide: its box would point at the wrong place of this one.
  assert.deepEqual(issueCodes(await edit(moveTo('el_1_1'))), ['unknown_element']);

  const picture = findDeckElement(deck, 'el_2_2');
  assert.ok(picture);
  for (const bbox of [{ x: 0.5, y: 0.5, w: 0, h: 0 }, { x: 1.5, y: 0.1, w: 0.2, h: 0.2 }]) {
    const elements = { ...deck.elements, el_2_2: { ...picture, bbox } };
    const result = await edit(moveTo('el_2_2'), { deck: { ...deck, elements } });
    assert.deepEqual(issueCodes(result), ['element_without_box']);
  }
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
      const result = await applyPlanEdits(recordedPlan, inputDeck, { ...baseOf(recordedPlan), ops: sameRefs }, { reassemble: false });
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

// ── The fact check, and what changed ─────────────────────────────────────────

test('an edit to anything the fact check reads clears it; any other edit keeps it', async () => {
  const factCheck = { passed: true, unsupported_claims: [], questions: [] };
  const checkedPlan = { ...plan, fact_check: factCheck };
  const scene = sceneOf(plan, 'scn_02');
  const cases: [unknown[], object | null][] = [
    [[replace('/scenes/scn_02/narration/text', 'Revenue was nine billion.')], null],
    [[replace('/scenes/scn_02/narration/evidence_refs', [])], null],
    [FEATURE_THE_HEADING, null],
    [[replace('/outline', 'New.'), replace('/scenes/scn_02/duration', 9), replace('/scenes/scn_02/focus_order', [])], factCheck],
    // Replaced by what was already there: the check still describes these words.
    [[replace('/scenes/scn_02/narration/text', scene.narration.text), replace('/scenes/scn_02/element_ids', scene.element_ids)], factCheck],
  ];
  for (const [ops, expected] of cases) {
    assert.deepEqual(editedPlan(await edit(ops, { plan: checkedPlan })).fact_check, expected, JSON.stringify(ops));
  }
});

test('the result says what really changed in each edited scene', async () => {
  const sameText = replace('/scenes/scn_01/narration/text', sceneOf(plan, 'scn_01').narration.text);
  const result = await edit([...FEATURE_THE_HEADING, replace('/scenes/scn_02/duration', 9), sameText]);
  assert.ok(result.status === 'edited');
  assert.deepEqual(result.sceneChanges, [
    { sceneId: 'scn_01', textChanged: false, evidenceRefsChanged: false, elementsChanged: false, setsDuration: false, setsCameraMoves: false },
    { sceneId: 'scn_02', textChanged: false, evidenceRefsChanged: true, elementsChanged: true, setsDuration: true, setsCameraMoves: false },
  ]);
});

// ── A plan or ops that cannot be used ────────────────────────────────────────

const OUTLINE_OP = replace('/outline', 'New.');

test('a plan that does not fit the deck is refused before any op is read', async () => {
  assert.deepEqual(issueCodes(await edit([], { plan: { ...plan, deck_id: 'deck_other' } })), ['deck_mismatch']);
  const sameIds = plan.scenes.map((scene) => ({ ...scene, id: 'scn_01' }));
  assert.deepEqual(issueCodes(await edit([OUTLINE_OP], { plan: { ...plan, scenes: sameIds } })), ['duplicate_scene_id', 'duplicate_scene_id']);
  const otherUnit = plan.scenes.map((scene) => ({ ...scene, source_unit_id: 'unit_9' }));
  assert.equal(issueCodes(await edit([OUTLINE_OP], { plan: { ...plan, scenes: otherUnit } }))[0], 'unknown_unit');
});

test('ops of the wrong outer shape are refused', async () => {
  for (const edits of [null, [], 'x', {}, { ops: [OUTLINE_OP] }, { base_revision: 0.5, ops: [OUTLINE_OP] }, { base_revision: 0, ops: {} }, { ...baseOf(plan), base_fingerprint: 5, ops: [OUTLINE_OP] }]) {
    assert.deepEqual(issueCodes(await applyPlanEdits(plan, deck, edits, { reassemble: false })), ['edits_invalid'], JSON.stringify(edits));
  }
  for (const op of [null, 'x', []]) {
    assert.deepEqual(issueCodes(await edit([op])), ['op_invalid']);
  }
});

// Two plans made one after the other are both at revision 0 and share their scene ids.
test('an edit made for another plan with the same revision is refused', async () => {
  const [firstScene, ...otherScenes] = plan.scenes;
  assert.ok(firstScene);
  const newPlan = { ...plan, scenes: [{ ...firstScene, narration: { ...firstScene.narration, text: 'New words.' } }, ...otherScenes] };
  const oldEdits = { ...baseOf(plan), ops: [OUTLINE_OP] };
  const result = await applyPlanEdits(newPlan, deck, oldEdits, { reassemble: false });
  assert.deepEqual(result, {
    status: 'refused',
    issues: [{
      code: 'other_plan',
      sceneId: null,
      message: 'The ops were made for a plan with other content, although its revision was also 0; read the plan again and redo the edit.',
    }],
  });
  assert.equal((await applyPlanEdits(plan, deck, oldEdits, { reassemble: false })).status, 'edited');
});

test('an edit that does not say which plan it was made for is refused', async () => {
  const result = await applyPlanEdits(plan, deck, { base_revision: 0, ops: [OUTLINE_OP] }, { reassemble: false });
  assert.deepEqual(result, {
    status: 'refused',
    issues: [{
      code: 'fingerprint_missing',
      sceneId: null,
      message: 'The ops have no "base_fingerprint", so they may have been made for another plan; run inspect, check that the ops fit this plan, and add the value it prints.',
    }],
  });
});

test('an edit still fits after a check, and each edit names the plan the last one made', async () => {
  const checkedPlan = { ...plan, fact_check: { passed: true, unsupported_claims: [], questions: [] } };
  const first = editedPlan(await applyPlanEdits(checkedPlan, deck, { ...baseOf(plan), ops: [OUTLINE_OP] }, { reassemble: false }));
  // What the command prints for the next edit is the fingerprint of the plan read back.
  const readBack = parseVideoPlan(JSON.parse(JSON.stringify(first)));
  assert.equal(planFingerprint(readBack), planFingerprint(first));
  const old = await applyPlanEdits(readBack, deck, { ...baseOf(plan), ops: [OUTLINE_OP] }, { reassemble: false });
  assert.deepEqual(issueCodes(old), ['stale_revision']);
});

test('500 ops are applied and 501 or 10,000 are refused', async () => {
  assert.equal(editedPlan(await edit(Array(500).fill(OUTLINE_OP))).outline, 'New.');
  assert.deepEqual(issueCodes(await edit(Array(501).fill(OUTLINE_OP))), ['too_many_ops']);
  assert.deepEqual(issueCodes(await edit(Array(10_000).fill(OUTLINE_OP))), ['too_many_ops']);
});

test('every problem is reported, each with the number of its op', async () => {
  const result = await edit([replace('/id', 'x'), OUTLINE_OP, replace('/scenes/~0~1/duration', 3), replace('/voice_id', 4)]);
  assert.equal(result.status, 'refused');
  assert.deepEqual(result.issues.map((issue) => issue.code), ['path_not_editable', 'unknown_scene', 'value_invalid']);
  assert.deepEqual(result.issues.map((issue) => issue.message.split(':')[0]), ['Op 1', 'Op 3', 'Op 4']);
});

test('a message shows text from the file escaped and cut short', async () => {
  const hostilePath = `/\u001b[2J\u009b2J\u202e\n${'x'.repeat(500_000)}`;
  const result = await edit([replace(hostilePath, 'x')]);
  assert.equal(result.status, 'refused');
  const message = result.issues[0]?.message ?? '';
  assert.ok(message.length < 400, `${message.length}`);
  assert.doesNotMatch(message, /[\u0000-\u001f\u007f-\u009f\u202e]/);
});

test('numbers that are not usable seconds are refused', async () => {
  for (const duration of [NaN, Infinity, -Infinity]) {
    assert.deepEqual(issueCodes(await edit([replace('/scenes/scn_02/duration', duration)])), ['value_invalid']);
  }
  assert.deepEqual(issueCodes(await edit([replace('/scenes/scn_02/duration', 601)])), ['too_long']);
});

test('lists are bounded', async () => {
  const refs = Array(1_001).fill('el_2_3:table_cell:0.0');
  const move = { kind: 'hold', start: 0, duration: 1 };
  assert.deepEqual(issueCodes(await edit([replace('/scenes/scn_02/narration/evidence_refs', refs)])), ['value_invalid']);
  assert.deepEqual(issueCodes(await edit([replace('/scenes/scn_02/focus_order', Array(1_001).fill(move))])), ['value_invalid']);
});

test('a scene that already cites more than 1,000 ids is refused, and one with 1,000 is not', async () => {
  // The op names only element_ids; the long list was in the plan before.
  const withRefs = (count: number): VideoPlan => ({
    ...plan,
    scenes: plan.scenes.map((scene) => ({ ...scene, narration: { ...scene.narration, evidence_refs: Array(count).fill('el_2_3:table_cell:0.0') } })),
  });
  const ops = [replace('/scenes/scn_02/element_ids', ['el_2_3'])];
  editedPlan(await edit(ops, { plan: withRefs(1_000) }));
  assert.deepEqual(issueCodes(await edit(ops, { plan: withRefs(1_001) })), ['value_invalid']);
});

test('a revision that cannot be raised is refused', async () => {
  const result = await edit([OUTLINE_OP], { plan: { ...plan, revision: Number.MAX_SAFE_INTEGER } });
  assert.deepEqual(issueCodes(result), ['plan_invalid']);
});

test('camera boxes outside the slide are kept, and render keeps the camera inside the frame', async () => {
  const boxes = [{ x: -5, y: 7, w: 0.2, h: 0.2 }, { x: 1.7e308, y: -1.7e308, w: 1.7e308, h: -1 }, { x: 0, y: 0, w: 0, h: 0 }];
  const moves = boxes.map((bbox, index) => ({ kind: 'pan', element_id: null, bbox, start: index, duration: 1 }));
  const edited = editedPlan(await edit([replace('/scenes/scn_02/focus_order', moves)]));
  assert.deepEqual(sceneOf(edited, 'scn_02').focus_order, moves);

  const background = { sha256: 'a'.repeat(64), media_type: 'image/png', path: 'assets/a.png', url: null };
  const picturedDeck = { ...deck, units: deck.units.map((unit) => ({ ...unit, background })) };
  const compiled = compileManifest({
    deck: picturedDeck,
    plan: edited,
    pictureSizes: new Map([['assets/a.png', { width: 1920, height: 1080 }]]),
    metrics: await loadCaptionFontMetrics(),
    options: { burnedCaptions: true, watermarkText: null },
  });
  assert.equal(compiled.status, 'ready', JSON.stringify(compiled));
  for (const segment of compiled.manifest.scenes[1]?.camera.segments ?? []) {
    assert.ok(segment.to.x >= 0 && segment.to.x + 1 / segment.to.zoom <= 1 + 1e-9);
    assert.ok(segment.to.y >= 0 && segment.to.y + 1 / segment.to.zoom <= 1 + 1e-9);
  }
});
