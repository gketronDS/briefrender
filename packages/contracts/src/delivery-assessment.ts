// What can be said about a pull request from its recorded state. The rule that picks one is
// assessDelivery (apps/orchestrator/sources/github/assess-delivery.ts); the words are here
// because a brief and facts-check.json hold them too.
// docs/collecting-from-github.md explains each with an example.
import { z } from 'zod';

export const DeliveryAssessmentSchema = z.enum([
  'delivered_and_checked',
  // It reached the default branch, and a later commit there says that it undoes it.
  'delivered_then_reverted',
  // The checks passed on the pull request's own last commit; none settled the merged result.
  'delivered_checked_before_merge',
  'delivered_checks_failing',
  // Still running, or ended with a result this version does not know.
  'delivered_checks_pending',
  // GitHub no longer has one of the commits, so its checks could not be read.
  'delivered_checks_unavailable',
  'delivered_unchecked',
  // Merged into a branch that is not the default one, which does not contain the merge commit.
  'merged_elsewhere',
  'merged_reach_unknown',
  'in_progress',
  'dropped',
]);

export type DeliveryAssessment = z.output<typeof DeliveryAssessmentSchema>;
