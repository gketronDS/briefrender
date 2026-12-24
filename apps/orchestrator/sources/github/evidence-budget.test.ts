import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Checks } from '../../../../packages/contracts/src/repository-evidence.ts';
import { createEvidenceBudget } from './evidence-budget.ts';

function withChecks(name: string, atMerge: number, atHead: number): { checks: Checks } {
  const checksAt = (count: number) => ({ commit: 'a', summary: 'passed' as const, runs: Array.from({ length: count }, () => ({ name, outcome: 'success' as const })) });
  return { checks: { merge_commit: checksAt(atMerge), head_commit: checksAt(atHead) } };
}

test('counts the checks at both commits, up to 100,000 in all', () => {
  const budget = createEvidenceBudget();
  const twoThousand = withChecks('test', 1_000, 1_000);
  for (let count = 0; count < 50; count += 1) {
    budget.spend(twoThousand);
  }
  assert.throws(() => budget.spend(withChecks('test', 0, 1)), {
    code: 'evidence_too_large',
    message: 'The pull requests hold more than 100000 checks or 20 MB of text in all, the most one file can hold; ask for fewer with --since or --pulls.',
  });
});

test('counts the text as it will be written, up to 20 MB in all', () => {
  const budget = createEvidenceBudget();
  // Each control character is written as six, so this is a little over 6 MB.
  const sixMegabytes = withChecks('\u0001'.repeat(1_000), 1_000, 0);
  budget.spend(sixMegabytes);
  budget.spend(sixMegabytes);
  budget.spend(sixMegabytes);
  assert.throws(() => budget.spend(sixMegabytes), { code: 'evidence_too_large' });
});
