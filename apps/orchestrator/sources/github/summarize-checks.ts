// What the checks at one commit say together. GitHub has two kinds, check runs and the older
// commit statuses, each with its own words; both are first turned into one CheckOutcome.
import type { CheckOutcome, CheckRun, CommitChecks } from '../../../../packages/contracts/src/repository-evidence.ts';

const CHECK_RUN_CONCLUSIONS: ReadonlySet<string> = new Set<CheckOutcome>([
  'success',
  'failure',
  'neutral',
  'cancelled',
  'skipped',
  'timed_out',
  'action_required',
  'stale',
]);
const COMMIT_STATUS_STATES: ReadonlySet<string> = new Set<CheckOutcome>(['success', 'failure', 'error', 'pending']);

const FAILED_OUTCOMES: ReadonlySet<CheckOutcome> = new Set<CheckOutcome>(['failure', 'error', 'timed_out', 'cancelled', 'action_required']);
// 'unknown' is here so that a word GitHub adds later can never be read as a pass.
const UNSETTLED_OUTCOMES: ReadonlySet<CheckOutcome> = new Set<CheckOutcome>(['pending', 'unknown']);

export function isFailedOutcome(outcome: CheckOutcome): boolean {
  return FAILED_OUTCOMES.has(outcome);
}

export function isUnsettledOutcome(outcome: CheckOutcome): boolean {
  return UNSETTLED_OUTCOMES.has(outcome);
}

// A check run has a conclusion only once its status is 'completed'; any other status, known
// or not, means it is still going.
export function checkRunOutcome(status: string, conclusion: string | null): CheckOutcome {
  if (status !== 'completed') {
    return 'pending';
  }
  if (conclusion !== null && CHECK_RUN_CONCLUSIONS.has(conclusion)) {
    return conclusion as CheckOutcome;
  }
  return 'unknown';
}

export function commitStatusOutcome(state: string): CheckOutcome {
  return COMMIT_STATUS_STATES.has(state) ? (state as CheckOutcome) : 'unknown';
}

// The order of the questions matters: one failure outweighs everything, and one unfinished
// check outweighs any number of passes.
export function summarizeChecks(runs: readonly CheckRun[]): CommitChecks['summary'] {
  if (runs.some((run) => isFailedOutcome(run.outcome))) {
    return 'failed';
  }
  if (runs.some((run) => isUnsettledOutcome(run.outcome))) {
    return 'pending';
  }
  if (runs.some((run) => run.outcome === 'success')) {
    return 'passed';
  }
  return 'none';
}
