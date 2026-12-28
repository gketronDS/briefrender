// The plan job without a model and without a price: the free stand-in writes the plan. It takes
// the same way through the queue, the worker and the saving, so all of that can be tried first.
import { planNotes } from '../../../packages/contracts/src/video-plan.ts';
import type { JobResult } from '../../../packages/server/src/jobs/job-types.ts';
import { startJob } from '../../../packages/server/src/jobs/request-job.ts';
import type { JobHandler } from '../../../packages/server/src/jobs/worker.ts';
import type { Principal } from '../../../packages/server/src/ports.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { FREE_STAND_IN_NOTE, createFreeStandInGateway } from '../director/free-stand-in.ts';
import { defaultPlanSettings } from '../director/plan-settings.ts';
import { withSomethingToSay } from '../director/stand-in-words.ts';
import { directWithProgress, planningHandler } from './plan-job.ts';

// A kind of its own, so that no worker can take a practice run for one that was paid for.
export const PRACTICE_PLAN_JOB = 'practice-plan';

export interface PracticePlanToStart {
  projectId: string;
  versionNumber: number;
  requestId: string;
}

export function startPracticePlanJob(services: ProjectServices, principal: Principal, toStart: PracticePlanToStart): Promise<JobResult> {
  const { projectId, versionNumber, requestId } = toStart;
  return startJob(services.database, services.ids, principal, { kind: PRACTICE_PLAN_JOB, projectId, input: { versionNumber }, requestId, budget: null });
}

export function practicePlanJobHandler(services: ProjectServices): JobHandler {
  return planningHandler(services, async (_job, tools, deck) => {
    const settings = await withSomethingToSay(deck, defaultPlanSettings(deck));
    const plan = await directWithProgress(deck, createFreeStandInGateway(), settings, tools);
    // The note travels with the plan, so nobody mistakes it for a model's work later.
    return { ...plan, notes: [...planNotes(plan), FREE_STAND_IN_NOTE] };
  });
}
