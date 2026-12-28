// The report of a single run: what failed, what is still open, and what it cost. To say whether a
// version is better, two runs are needed: see compare-runs.ts.
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { draftLines } from './comparison-report.ts';
import type { Attempt, RunRecord } from './run-record.ts';

export function runLines(record: RunRecord): string[] {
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
    '',
    ...exam.cases.flatMap((item) => [`${item.id}`, ...item.asks.map((ask) => claimLine(ask.id, ask.critical, attempts.filter((attempt) => attempt.case_id === item.id)))]),
    '',
    ...costLines(attempts, kind === 'real'),
    `Traces: ${attempts.filter((attempt) => attempt.trace_id !== null).length} of ${attempts.length} attempts name one`,
  ];
}

function claimLine(id: string, isCritical: boolean, attempts: Attempt[]): string {
  const marks = attempts.flatMap((attempt) => attempt.marks).filter((mark) => mark.id === id);
  const count = (outcome: string) => marks.filter((mark) => mark.outcome === outcome).length;
  const open = count('undecided');
  return `  ${id}${isCritical ? ' (critical)' : ''}: ${count('met')} met, ${count('not_met')} not met${open === 0 ? '' : `, ${open} not decided yet`}`;
}

function costLines(attempts: Attempt[], isPaid: boolean): string[] {
  const estimated = attempts.reduce((sum, attempt) => sum + attempt.costs.model_estimated_usd, 0);
  const tokens = attempts.reduce((sum, { tokens: { input, output } }) => sum + input + output, 0);
  return [`Cost by our price list: $${estimated.toFixed(4)} for ${tokens} tokens.${isPaid ? ' A request that failed without a usage report is not in it. The bill of the provider decides.' : ''}`];
}
