// Replays the plan edits recorded from the Python reference. The cases are in
// apps/orchestrator/fixtures/reference/plan-edit-cases.json (see the README there).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { CameraMove, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { paddedBbox } from './assemble.ts';
import { applyPlanEdits } from './plan-edits.ts';
import { planFingerprint } from './plan-fingerprint.ts';
import { pythonSum } from './python-text.ts';
import { readInputDeck } from './testing/reference-runs.ts';

interface RecordedEdit {
  base_revision: number;
  ops: unknown[];
}
interface EditCase extends RecordedEdit {
  name: string;
  plan: string;
  earlier_edits: RecordedEdit[];
  outcome:
    | { status: 'edited'; changed_fields: Record<string, unknown>; changed_scenes: Record<string, unknown> }
    | { status: 'invalid_ops' }
    | { status: 'conflict'; current_revision: number };
}

// Where this port differs on purpose, and the code it gives instead.
// The reasons are in docs/editing-a-plan.md, "Differences from the reference".
const INTENDED_DIFFERENCES: ReadonlyMap<string, string> = new Map([
  ['stale on another path is rebased', 'stale_revision'],
  // The path is editable here; the recorded value is refused because the scene still cites the
  // element it replaces. plan-edits.test.ts has the accepted edit.
  ['element ids', 'unknown_evidence'],
  ['unknown evidence id', 'unknown_evidence'],
  ['duration as text', 'value_invalid'],
  ['duration true', 'value_invalid'],
  ['duration zero', 'scene_duration_invalid'],
  ['duration negative', 'scene_duration_invalid'],
  ['duration huge', 'too_long'],
]);

const fixtureUrl = new URL('../fixtures/reference/plan-edit-cases.json', import.meta.url);
const fixture = JSON.parse(await readFile(fixtureUrl, 'utf8')) as { plans: Record<string, unknown>; cases: EditCase[] };
const deck = await readInputDeck('basic-shapes');

// The reference has no `base_fingerprint`, so its recorded edits have none, and here an edit
// without one is refused. Each case names the plan it was recorded on, so the replay adds that
// plan's fingerprint and leaves the recorded file as it is.
function applyRecordedEdit(plan: VideoPlan, { base_revision, ops }: RecordedEdit) {
  const edits = { base_revision, base_fingerprint: planFingerprint(plan), ops };
  return applyPlanEdits(plan, deck, edits, { reassemble: false });
}

// The recorded case holds only what changed, so the expected plan is the start plus that.
// Three things differ from the reference on purpose, whatever the case:
// - the reference leaves total_duration as it was when a scene's duration changes; here it is
//   always the scenes' sum;
// - the reference stores a camera move that names an element but has no box as it came; here
//   the move gets the element's box, padded as the planner pads it;
// - the reference keeps fact_check; here an edit to anything the check reads clears it.
function expectedPlan(start: VideoPlan, outcome: Extract<EditCase['outcome'], { status: 'edited' }>): VideoPlan {
  const scenes = start.scenes.map((scene) => outcome.changed_scenes[scene.id] ?? scene);
  const expected = parseVideoPlan({ ...start, ...outcome.changed_fields, scenes });
  const totalDuration = pythonSum(expected.scenes.map((scene) => scene.duration));
  const boxedScenes = expected.scenes.map((scene) => ({ ...scene, focus_order: scene.focus_order.map(withElementBox) }));
  const checkedWords = (plan: VideoPlan) => plan.scenes.map(({ narration, element_ids }) => [narration.text, narration.evidence_refs, element_ids]);
  const factCheck = isDeepStrictEqual(checkedWords(start), checkedWords(expected)) ? expected.fact_check : null;
  return { ...expected, scenes: boxedScenes, total_duration: totalDuration, fact_check: factCheck };
}

function withElementBox(move: CameraMove): CameraMove {
  const element = deck.elements[move.element_id ?? ''];
  return move.bbox !== null || element === undefined ? move : { ...move, bbox: paddedBbox(element.bbox) };
}

for (const oneCase of fixture.cases) {
  test(`reference edit: ${oneCase.name}`, async () => {
    let start = parseVideoPlan(fixture.plans[oneCase.plan]);
    for (const earlier of oneCase.earlier_edits) {
      const result = await applyRecordedEdit(start, earlier);
      assert.equal(result.status, 'edited');
      start = result.plan;
    }
    const startCopy = structuredClone(start);
    const result = await applyRecordedEdit(start, oneCase);
    assert.deepEqual(start, startCopy, 'the input plan is not changed');

    const ownCode = INTENDED_DIFFERENCES.get(oneCase.name);
    if (ownCode !== undefined) {
      const code = result.status === 'refused' ? result.issues[0]?.code : null;
      assert.equal(code, ownCode);
      return;
    }
    if (oneCase.outcome.status === 'edited') {
      assert.equal(result.status, 'edited', JSON.stringify(result));
      assert.deepEqual(result.plan, expectedPlan(start, oneCase.outcome));
      return;
    }
    assert.equal(result.status, 'refused');
    const isStale = result.issues[0]?.code === 'stale_revision';
    assert.equal(isStale, oneCase.outcome.status === 'conflict');
    if (oneCase.outcome.status === 'conflict') {
      assert.equal(start.revision, oneCase.outcome.current_revision);
    }
  });
}

test('the reference leaves total_duration behind when a duration changes; this port does not', async () => {
  const oneCase = fixture.cases.find((candidate) => candidate.name === 'duration leaves total_duration');
  assert.ok(oneCase?.outcome.status === 'edited');
  assert.ok(!('total_duration' in oneCase.outcome.changed_fields));
  const start = parseVideoPlan(fixture.plans[oneCase.plan]);
  const result = await applyRecordedEdit(start, oneCase);
  assert.ok(result.status === 'edited');
  assert.notEqual(result.plan.total_duration, start.total_duration);
  assert.equal(result.plan.total_duration, pythonSum(result.plan.scenes.map((scene) => scene.duration)));
});

test('every intended difference names a recorded case', () => {
  const names = new Set(fixture.cases.map((oneCase) => oneCase.name));
  for (const name of INTENDED_DIFFERENCES.keys()) {
    assert.ok(names.has(name), name);
  }
});
