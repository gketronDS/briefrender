// What the checks at one commit say together. The collector uses this rule to write a summary,
// and the contract uses it to refuse a file whose summary says something else.
import type { CheckOutcome, CheckRun, ChecksSummary } from './repository-evidence.ts';

const FAILED_OUTCOMES: ReadonlySet<CheckOutcome> = new Set<CheckOutcome>([
  'failure',
  'error',
  'timed_out',
  'cancelled',
  'action_required',
  'startup_failure',
]);
// 'unknown' is here so that a word GitHub adds later can never be read as a pass.
const UNSETTLED_OUTCOMES: ReadonlySet<CheckOutcome> = new Set<CheckOutcome>(['pending', 'unknown']);

export function isFailedOutcome(outcome: CheckOutcome): boolean {
  return FAILED_OUTCOMES.has(outcome);
}

// The order of the questions matters: one failure outweighs everything, and one unfinished
// check outweighs any number of passes.
export function summarizeChecks(runs: readonly CheckRun[]): Exclude<ChecksSummary, 'unavailable'> {
  if (runs.some((run) => isFailedOutcome(run.outcome))) {
    return 'failed';
  }
  if (runs.some((run) => UNSETTLED_OUTCOMES.has(run.outcome))) {
    return 'pending';
  }
  if (runs.some((run) => run.outcome === 'success')) {
    return 'passed';
  }
  return 'none';
}
