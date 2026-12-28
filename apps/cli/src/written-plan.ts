// Tells whether plan.json is still what `plan` wrote. Planning again replaces the file, and the
// changes that a person made to the words would be gone without a trace.
//
// `plan` keeps the fingerprint of the plan it wrote. A report that `check` adds to plan.json is no
// part of that fingerprint, because it is no change by a person.
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { planFingerprint } from '../../orchestrator/director/plan-fingerprint.ts';
import { readPlanFile, readPlanFingerprintFile } from './edit-files.ts';
import { planJsonPath } from './plan-files.ts';

// What PLAN_FINGERPRINT_FILE holds for this plan. Parsed first, because it is compared with a plan
// that was read from its file.
export function writtenPlanJson(plan: VideoPlan): { sha256: string } {
  return { sha256: planFingerprint(parseVideoPlan(JSON.parse(JSON.stringify(plan)))) };
}

// The sentence that says why planning again could lose something, or null when it could not.
export async function whyNotReplacePlan(folder: string): Promise<string | null> {
  const path = planJsonPath(folder);
  const plan = await readPlanFile(folder);
  if (!plan.ok) {
    return plan.issue.code === 'file_missing' ? null : `${path} is already there and cannot be read, so it may hold changes of yours.`;
  }
  const written = await readPlanFingerprintFile(folder);
  if (written === null) {
    return `${path} is already there, and nothing shows whether you changed it since it was planned.`;
  }
  return written === planFingerprint(plan.value) ? null : `${path} was changed since it was planned.`;
}
