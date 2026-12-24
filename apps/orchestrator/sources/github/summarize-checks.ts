// Turns GitHub's words for a check into one CheckOutcome. GitHub has two kinds, check runs and
// the older commit statuses, each with its own words. The rule that sums them up is in the
// contract's check-summary.ts, so that a file can be checked against it as well.
export { isFailedOutcome, summarizeChecks } from '../../../../packages/contracts/src/check-summary.ts';
import type { CheckOutcome } from '../../../../packages/contracts/src/repository-evidence.ts';

const CHECK_RUN_CONCLUSIONS: ReadonlySet<string> = new Set<CheckOutcome>([
  'success',
  'failure',
  'neutral',
  'cancelled',
  'skipped',
  'timed_out',
  'action_required',
  'startup_failure',
  'stale',
]);
const COMMIT_STATUS_STATES: ReadonlySet<string> = new Set<CheckOutcome>(['success', 'failure', 'error', 'pending']);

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
