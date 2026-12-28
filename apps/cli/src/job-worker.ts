// `job work`: does the waiting jobs of every saved project, and the upkeep beside them, until it
// is stopped. Several can run at the same time.
import { runWorker } from '../../../packages/server/src/jobs/worker.ts';
import type { JobHandler } from '../../../packages/server/src/jobs/worker.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { fileCheckTask } from '../../../packages/server/src/upkeep/file-check-task.ts';
import { runUpkeep } from '../../../packages/server/src/upkeep/run-upkeep.ts';
import { createAnthropicGateway } from '../../orchestrator/gateway/anthropic-gateway.ts';
import { PLAN_JOB, planJobHandler } from '../../orchestrator/jobs/plan-job.ts';
import { PRACTICE_PLAN_JOB, practicePlanJobHandler } from '../../orchestrator/jobs/practice-plan-job.ts';
import { paidRunRefusal } from './plan-command.ts';
import type { PlanEnvironment } from './plan-command.ts';

export interface WorkOptions {
  stop: AbortSignal;
  log(line: string): void;
  pollMs?: number;
}

// Without a usable key the paid jobs are left in the queue for a worker that has one.
export async function workOnJobs(services: ProjectServices, { env, fetch }: Pick<PlanEnvironment, 'env' | 'fetch'>, options: WorkOptions): Promise<void> {
  const { stop, log, pollMs } = options;
  const handlers: Record<string, JobHandler> = { [PRACTICE_PLAN_JOB]: practicePlanJobHandler(services) };
  const noPaidWork = paidRunRefusal(env);
  if (noPaidWork === null) {
    handlers[PLAN_JOB] = planJobHandler(services, () => createAnthropicGateway({ apiKey: env.ANTHROPIC_API_KEY ?? '', fetch }));
    log('This worker does paid plans that were approved, and free practice runs.');
  } else {
    log(`This worker does free practice runs only. ${noPaidWork}`);
  }
  // The upkeep must not go on alone when the worker ends for a reason of its own.
  const workerEnded = new AbortController();
  const work = runWorker({ database: services.database, handlers, stop, log, pollMs }).finally(() => workerEnded.abort());
  await Promise.all([work, runUpkeep([fileCheckTask(services, log)], { stop: workerEnded.signal, log })]);
}
