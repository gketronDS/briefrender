import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { planFingerprint } from './plan-fingerprint.ts';
import { readReferenceRun } from './testing/reference-runs.ts';

const plan = parseVideoPlan((await readReferenceRun('basic-shapes', 'standard')).video_plan);

test('a fingerprint is 64 hexadecimal digits, the same each time', () => {
  assert.match(planFingerprint(plan), /^[0-9a-f]{64}$/);
  assert.equal(planFingerprint(plan), planFingerprint(structuredClone(plan)));
});

test('any other content gives another fingerprint', () => {
  const [firstScene, ...otherScenes] = plan.scenes;
  assert.ok(firstScene);
  const others: VideoPlan[] = [
    { ...plan, revision: 1 },
    { ...plan, id: 'plan_other' },
    { ...plan, outline: 'Other.' },
    { ...plan, scenes: otherScenes },
    { ...plan, scenes: [...otherScenes, firstScene] },
    { ...plan, scenes: [{ ...firstScene, duration: firstScene.duration + 0.001 }, ...otherScenes] },
    { ...plan, elements: {} },
    { ...plan, note: 'a key this version does not know' },
  ];
  const fingerprints = [plan, ...others].map(planFingerprint);
  assert.equal(new Set(fingerprints).size, fingerprints.length);
});

test('lists and objects that join to the same text are told apart', () => {
  const extras = [[['a', 'b']], [['a'], 'b'], ['a,b'], [['a', 'b'], []], [{ a: 'b' }], [{ a: 'b', c: null }], ['1'], [1], [null]];
  const fingerprints = extras.map((extra) => planFingerprint({ ...plan, extra }));
  assert.equal(new Set(fingerprints).size, extras.length);
});

// `check` writes its result into plan.json without changing anything an edit builds on.
test('a fact check, the order of keys and the layout of the file do not count', () => {
  const checked = { ...plan, fact_check: { passed: true, unsupported_claims: [], questions: [] } };
  assert.equal(planFingerprint(checked), planFingerprint(plan));
  const reversed = Object.fromEntries(Object.entries(plan).reverse());
  assert.equal(planFingerprint(parseVideoPlan(reversed)), planFingerprint(plan));
  assert.equal(planFingerprint(parseVideoPlan(JSON.parse(JSON.stringify(plan, null, 4)))), planFingerprint(plan));
  assert.equal(planFingerprint({ ...plan, leftOut: undefined, extra: -0 }), planFingerprint({ ...plan, extra: 0 }));
});

test('lists nested very deeply are no trouble', () => {
  const nested = (depth: number) => JSON.parse(`${'['.repeat(depth)}${']'.repeat(depth)}`) as unknown;
  const fingerprints = [200_000, 200_001].map((depth) => planFingerprint({ ...plan, extra: nested(depth) }));
  assert.notEqual(fingerprints[0], fingerprints[1]);
});
