// The parity proof: the TypeScript check gives the report the Python reference gave.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { NarrationFactCheck } from '../../../packages/contracts/src/fact-check.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { FixtureDeckName } from '../../media-executor/src/testing/fixture-decks.ts';
import { checkPlan } from './fact-check.ts';
import { readReferenceRun } from './testing/reference-runs.ts';
import type { ReferenceScenario } from './testing/reference-runs.ts';

interface RecordedRun {
  deck: FixtureDeckName;
  scenario: ReferenceScenario;
  report: NarrationFactCheck;
}

interface RecordedCase {
  name: string;
  plan: unknown;
  report: NarrationFactCheck;
}

async function readFixture(fileName: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(`../fixtures/reference/${fileName}`, import.meta.url), 'utf8'));
}

const recordedRuns = (await readFixture('fact-check-runs.json')) as RecordedRun[];
const recordedCases = (await readFixture('fact-check-cases.json')) as RecordedCase[];

test('the recording covers the twelve plans and at least thirty made-up cases', () => {
  assert.equal(recordedRuns.length, 12);
  assert.ok(recordedCases.length >= 30);
});

for (const { deck, scenario, report } of recordedRuns) {
  test(`reports what the reference reported for ${deck}, ${scenario}`, async () => {
    const run = await readReferenceRun(deck, scenario);
    assert.deepStrictEqual(checkPlan(parseVideoPlan(run.video_plan)), report);
  });
}

for (const { name, plan, report } of recordedCases) {
  test(`reports what the reference reported: ${name}`, () => {
    assert.deepStrictEqual(checkPlan(parseVideoPlan(plan)), report);
  });
}

test('reads only the plan and leaves it as it was', async () => {
  const run = await readReferenceRun('charts', 'standard');
  const plan = parseVideoPlan(run.video_plan);
  const before = structuredClone(plan);
  checkPlan(plan);
  assert.deepStrictEqual(plan, before);
});

test('does not take a built-in property for an element', () => {
  const scene = { id: 's', source_unit_id: 'u', element_ids: ['toString', 'constructor'], narration: { text: '' }, duration: 1 };
  const plan = parseVideoPlan({ id: 'p', job_id: 'j', deck_id: 'd', total_duration: 1, scenes: [scene] });
  assert.deepStrictEqual(checkPlan(plan), { passed: true, unsupported_claims: [], questions: [] });
});
