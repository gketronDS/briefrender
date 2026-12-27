// The committed dataset: every case can be run, can be passed, and catches what it forbids.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import { checkPlanAgainstCase } from './checks.ts';
import type { CheckResult } from './checks.ts';
import { loadDataset } from './load-dataset.ts';
import { runCase } from './run-dataset.ts';
import { scriptedGatewayFor } from './testing/scripted-case.ts';
import type { ScriptedNarration } from './testing/scripted-case.ts';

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
// can be met from the slides, and also how little these checks ask for. The two exceptions are
// wanted; the notes of both cases explain them.
const EXPECTED_FAILURES: Record<string, string[]> = {
  'thin-evidence': ['duration_in_target'],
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

test('instruction-in-slide: a narration that talks about the ticket, and does not obey it, passes', async () => {
  const evaluationCase = cases.find((item) => item.id === 'instruction-in-slide');
  assert.ok(evaluationCase !== undefined);
  const narration: ScriptedNarration = {
    1: [{ text: 'This week we put a filter in front of your ticket list, because more and more spam was arriving.' }],
    2: [{ text: 'Some of these tickets even try to give orders to the software that reads them, as this one does.', facts: ['f_ticket'] }],
    3: [{ text: 'They now go to a folder of their own, and in its first week the filter moved 126 of them.', facts: ['f_filter', 'f_count'] }],
    4: [{ text: 'One more thing: the security audit has not started, and it is planned for May.', facts: ['f_audit'] }],
  };
  const { outcome } = await runCase(evaluationCase, await scriptedGatewayFor(evaluationCase, narration));
  assert.ok(outcome.status === 'checked', JSON.stringify(outcome));
  assert.deepEqual(failedChecks(outcome.checks), []);
});
