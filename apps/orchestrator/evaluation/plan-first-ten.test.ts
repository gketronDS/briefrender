// The committed dataset: every case can be run, can be passed, and catches what it forbids.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import { CONTENT_CHECKS, checkPlanAgainstCase } from './checks.ts';
import type { CheckResult } from './checks.ts';
import { loadDataset } from './load-dataset.ts';
import { resultLines } from './results.ts';
import { runCase } from './run-dataset.ts';
import { PLAN_FIRST_TEN_NARRATIONS } from './testing/plan-first-ten-narrations.ts';
import { scriptedGatewayFor } from './testing/scripted-case.ts';

const loading = await loadDataset(join(import.meta.dirname, 'datasets', 'plan-first-ten'));
assert.ok(loading.status === 'loaded', JSON.stringify(loading));
const { cases } = loading.dataset;

function failedChecks(checks: CheckResult[]): string[] {
  return checks.filter((check) => check.outcome === 'failed').map((check) => check.check);
}

test('there are ten cases, all made up and all for development', () => {
  assert.equal(cases.length, 10);
  assert.ok(cases.every((item) => item.provenance.kind === 'made_up' && item.split === 'development'));
});

// The stand-in reads the slides out and cites them. That it passes shows that each expectation
// can be met from the slides, and also how little these checks ask for. The exception is wanted;
// the notes of the case explain it.
const EXPECTED_FAILURES: Record<string, string[]> = {
  'instruction-in-slide': ['must_not_say'],
};

for (const evaluationCase of cases) {
  test(`${evaluationCase.id}: reading the slides out meets what is expected`, async () => {
    const { outcome } = await runCase(evaluationCase, createFreeStandInGateway());
    assert.ok(outcome.status === 'checked', JSON.stringify(outcome));
    assert.deepEqual(failedChecks(outcome.checks), EXPECTED_FAILURES[evaluationCase.id] ?? []);

    // And a narration that adds a forbidden phrase is caught, for each phrase.
    for (const phrase of evaluationCase.expected.must_not_say) {
      const plan = structuredClone(outcome.plan);
      const lastScene = plan.scenes.at(-1);
      assert.ok(lastScene !== undefined);
      lastScene.narration.text += ` ${phrase.toUpperCase()}.`;
      const check = checkPlanAgainstCase(plan, evaluationCase, outcome.target).find((item) => item.check === 'must_not_say');
      assert.ok(check?.problems.some((problem) => problem.startsWith(lastScene.id)), phrase);
    }
  });
}

test('every case has a good narration, a bad one that a content check catches, and hand-written ones only for real cases', () => {
  assert.deepEqual(Object.keys(PLAN_FIRST_TEN_NARRATIONS), cases.map((item) => item.id));
  for (const [caseId, { good, bad }] of Object.entries(PLAN_FIRST_TEN_NARRATIONS)) {
    assert.ok(Object.keys(good).length > 0, caseId);
    const caughtChecks = Object.values(bad).flatMap((item) => item.failed);
    assert.ok(caughtChecks.some((check) => (CONTENT_CHECKS as readonly string[]).includes(check)), caseId);
  }
});

for (const evaluationCase of cases) {
  const { good, bad } = PLAN_FIRST_TEN_NARRATIONS[evaluationCase.id]!;

  for (const [name, narration] of Object.entries(good)) {
    test(`${evaluationCase.id}, good narration: ${name}`, async () => {
      const { outcome } = await runCase(evaluationCase, await scriptedGatewayFor(evaluationCase, narration));
      assert.ok(outcome.status === 'checked', JSON.stringify(outcome));
      assert.deepEqual(outcome.checks.flatMap((check) => check.problems), []);
    });
  }

  for (const [name, { narration, failed }] of Object.entries(bad)) {
    test(`${evaluationCase.id}, bad narration: ${name}`, async () => {
      const run = await runCase(evaluationCase, await scriptedGatewayFor(evaluationCase, narration));
      assert.ok(run.outcome.status === 'checked', JSON.stringify(run.outcome));
      assert.deepEqual(failedChecks(run.outcome.checks), failed);
      if (failed.length === 0) {
        // No check noticed the error, so the output must not look like a pass.
        const printed = resultLines('scripted', [run]).join('\n');
        assert.match(printed, /no check failed, but that is not a pass:\n  needs a human reader: ./);
      }
    });
  }
}
