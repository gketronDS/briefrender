import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CheckOutcome } from '../../../../packages/contracts/src/repository-evidence.ts';
import { checkRunOutcome, commitStatusOutcome, summarizeChecks } from './summarize-checks.ts';

function summaryOf(...outcomes: CheckOutcome[]): string {
  return summarizeChecks(outcomes.map((outcome, index) => ({ name: `check ${index}`, outcome })));
}

test('one check that did not pass makes the summary failed, whatever the others say', () => {
  for (const outcome of ['failure', 'error', 'timed_out', 'cancelled', 'action_required', 'startup_failure'] as const) {
    assert.equal(summaryOf('success', 'pending', outcome), 'failed', outcome);
  }
});

test('with no failure, an unfinished or unknown result makes the summary pending', () => {
  assert.equal(summaryOf('success', 'pending'), 'pending');
  assert.equal(summaryOf('success', 'unknown'), 'pending');
});

test('passed needs at least one success; skipped, neutral and stale alone are none', () => {
  assert.equal(summaryOf('success', 'skipped', 'neutral', 'stale'), 'passed');
  assert.equal(summaryOf('skipped', 'neutral', 'stale'), 'none');
  assert.equal(summaryOf(), 'none');
});

test('a check run counts only once it is completed', () => {
  assert.equal(checkRunOutcome('completed', 'success'), 'success');
  assert.equal(checkRunOutcome('completed', 'timed_out'), 'timed_out');
  assert.equal(checkRunOutcome('completed', 'startup_failure'), 'startup_failure');
  assert.equal(checkRunOutcome('in_progress', null), 'pending');
  assert.equal(checkRunOutcome('a_new_status', 'success'), 'pending');
});

test('a completed check run with no result, or one this version does not know, is unknown', () => {
  for (const conclusion of [null, 'a_new_word', 'pending', 'toString']) {
    assert.equal(checkRunOutcome('completed', conclusion), 'unknown');
  }
});

test('a commit status keeps its state', () => {
  for (const state of ['success', 'failure', 'error', 'pending'] as const) {
    assert.equal(commitStatusOutcome(state), state);
  }
  assert.equal(commitStatusOutcome('expected'), 'unknown');
});
