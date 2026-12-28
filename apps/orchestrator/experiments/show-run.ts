// The report of a single run: what failed, what is still open, and what it cost. To say whether a
// version is better, two runs are needed: see compare-runs.ts.
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { draftLines } from './comparison-report.ts';
import type { Attempt, RunRecord } from './run-record.ts';

// Without the marks, so that somebody can still review the run without knowing them.
export function summaryLines(record: RunRecord): string[] {
  const { kind, exam, attempts, version_tested, question } = record;
  const count = (status: Attempt['status']) => attempts.filter((attempt) => attempt.status === status).length;
  const drafts = exam.cases.filter((item) => !item.approved).map((item) => item.id);
  return [
    ...(kind === 'rehearsal' ? ['REHEARSAL with stand-in replies. It shows that the machinery works and says nothing about quality.', ''] : []),
    ...draftLines(drafts),
    `Question: ${printableSentence(question.text)}`,
    `Version ${version_tested.commit.slice(0, 7)}${version_tested.uncommitted_changes === null ? '' : ' with changes that were not committed'}`,
    `Attempts: ${count('finished')} finished, ${count('crashed')} crashed, ${count('not_run')} not run`,
    ...attempts.filter((attempt) => attempt.failure !== null).map((attempt) => `  ${attempt.case_id} attempt ${attempt.attempt}: ${printableSentence(attempt.failure?.message ?? '')}`),
    ...costLines(attempts, kind === 'real'),
    `Traces: ${attempts.filter((attempt) => attempt.trace_id !== null).length} of ${attempts.length} attempts name one`,
  ];
}

export function markLines({ exam, attempts }: RunRecord): string[] {
  return exam.cases.flatMap((item) => {
    const own = attempts.filter((attempt) => attempt.case_id === item.id);
    return [item.id, ...item.asks.map((ask) => claimLine(ask.id, ask.critical, own))];
  });
}

function claimLine(id: string, isCritical: boolean, attempts: Attempt[]): string {
  const marks = attempts.flatMap((attempt) => attempt.marks).filter((mark) => mark.id === id);
  const count = (outcome: string) => marks.filter((mark) => mark.outcome === outcome).length;
  const open = count('undecided');
  return `  ${id}${isCritical ? ' (critical)' : ''}: ${count('met')} met, ${count('not_met')} not met${open === 0 ? '' : `, ${open} not decided yet`}`;
}

function costLines(attempts: Attempt[], isPaid: boolean): string[] {
  const sum = (read: (attempt: Attempt) => number) => attempts.reduce((total, attempt) => total + read(attempt), 0);
  const estimated = sum((attempt) => attempt.costs.model_estimated_usd);
  const atMost = sum((attempt) => attempt.costs.model_at_most_usd);
  const tokens = sum((attempt) => attempt.tokens.input + attempt.tokens.output);
  return [
    `Cost by our price list: $${estimated.toFixed(4)} for ${tokens} tokens`,
    ...(isPaid ? [`With every request that did not say what it used: at most $${atMost.toFixed(4)}. The provider's bill decides.`] : []),
  ];
}
