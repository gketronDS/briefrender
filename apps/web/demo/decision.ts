// Local FAC-65 C01 request for the demonstration decision in this scene.
import { createHash } from 'node:crypto';
import type { Observation } from './contracts.ts';

export interface DemonstrationDecisionRequest {
  id: string;
  kind: 'demonstration_design';
  expectedResult: 'demonstration_design';
  basis: { brief: string; evidence: string };
  objective: string;
  assignment: {
    goal: string;
    creatorReplies?: string[]; // present only when the creator has replied
    observations: Observation[];
    limits: string[];
  };
}

function digest(value: unknown): string {
  const serialized = JSON.stringify(value);
  const hash = createHash('sha256').update(serialized).digest('hex');
  return `sha256:${hash}`;
}

// Replies are the creator's deliberate choices (FAC-65 C07 human choices), so they are part
// of the brief basis: a reply always yields a new request ID and therefore a new paid approval.
// Without replies the request keeps exactly the bytes it had before replies existed, because
// reviewed batch artifacts depend on them: same keys in the same order, no creatorReplies key.
export function prepareDemonstrationDecision(
  selectedAttempts: Observation[],
  goal: string,
  creatorReplies: string[] = [],
): DemonstrationDecisionRequest | null {
  if (selectedAttempts.length === 0) return null;

  // Hash and send the same snapshot, including failed outcomes. A later change to
  // the selection must never change the evidence under a prepared request.
  const observations = structuredClone(selectedAttempts);
  const kind = 'demonstration_design';
  const objective = 'Choose what observed behavior to demonstrate so the viewer understands the goal.';
  const limits = [
    'Cite only the probeIds listed in observations.',
    'Conclusions apply only to the observed app, roles and action.',
    'If the observations cannot support a useful demonstration, answer needs_evidence.',
  ];

  if (creatorReplies.length === 0) {
    const basis = { brief: digest(goal), evidence: digest(observations) };
    const assignment = { goal, observations, limits };
    const id = digest({ kind, basis, objective, limits });
    return { id, kind, expectedResult: kind, basis, objective, assignment };
  }

  // A copy, so a later change to the caller's array cannot change a prepared request.
  const replies = [...creatorReplies];
  const basis = { brief: digest({ goal, creatorReplies: replies }), evidence: digest(observations) };
  const replyLimits = [
    ...limits,
    'Apply creatorReplies in order. A later reply overrides the goal and earlier replies where they conflict.',
  ];
  const assignment = { goal, creatorReplies: replies, observations, limits: replyLimits };
  const id = digest({ kind, basis, objective, limits: replyLimits });
  return { id, kind, expectedResult: kind, basis, objective, assignment };
}
