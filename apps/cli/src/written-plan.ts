// Tells whether plan.json is still what `plan` wrote. Planning again replaces the file, and the
// changes that a person made to the words would be gone without a trace.
//
// `plan` keeps the fingerprint of the plan it wrote. A report that `check` adds to plan.json is no
// part of that fingerprint, because it is no change by a person.
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { planFingerprint } from '../../orchestrator/director/plan-fingerprint.ts';
import { readPlanFile, readPlanFingerprints } from './edit-files.ts';
import { planJsonPath } from './plan-files.ts';

// What PLAN_FINGERPRINT_FILE holds when this plan is about to be written: this plan and the one
// before it. If the command is stopped before plan.json is replaced, the earlier plan is still known.
export async function writtenPlansJson(folder: string, plan: VideoPlan): Promise<{ sha256: string[] }> {
  // Parsed first, because it is compared with a plan that was read from its file.
  const next = planFingerprint(parseVideoPlan(JSON.parse(JSON.stringify(plan))));
  const [previous] = await readPlanFingerprints(folder);
  return { sha256: previous === undefined || previous === next ? [next] : [next, previous] };
}

// The sentence that says why planning again could lose something, or null when it could not.
export async function whyNotReplacePlan(folder: string): Promise<string | null> {
  const path = planJsonPath(folder);
  const plan = await readPlanFile(folder);
  if (!plan.ok) {
    return plan.issue.code === 'file_missing' ? null : `${path} is already there and cannot be read, so it may hold changes of yours.`;
  }
  const written = await readPlanFingerprints(folder);
  if (written.length === 0) {
    return `${path} is already there, and nothing shows whether you changed it since it was planned.`;
  }
  return written.includes(planFingerprint(plan.value)) ? null : `${path} was changed since it was planned.`;
}
