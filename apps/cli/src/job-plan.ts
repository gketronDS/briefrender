// `job plan`: shows the price of a plan for a saved project, and starts the job once the person
// has approved exactly that price.
import { randomUUID } from 'node:crypto';
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { JobView } from '../../../packages/server/src/jobs/job-types.ts';
import { readLatestJob } from '../../../packages/server/src/jobs/read-job.ts';
import type { Principal } from '../../../packages/server/src/ports.ts';
import { openProject } from '../../../packages/server/src/projects/open-project.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { PlanError } from '../../orchestrator/director/plan-errors.ts';
import type { RunPreview } from '../../orchestrator/director/preview.ts';
import { previewPlanJob, startPlanJob } from '../../orchestrator/jobs/plan-job.ts';
import { startPracticePlanJob } from '../../orchestrator/jobs/practice-plan-job.ts';
import { planCode } from './job-approval.ts';
import type { PlanChoice } from './job-arguments.ts';
import { JOB_COMMAND, countOf, isUnfinished, usd } from './job-lines.ts';

export type PlanAnswer =
  | { status: 'price'; lines: string[] }
  | { status: 'started'; job: JobView }
  | { status: 'refused'; message: string };

export async function planProject(services: ProjectServices, principal: Principal, projectId: string, how: PlanChoice): Promise<PlanAnswer> {
  const opened = await openProject(services, principal, { projectId });
  if (opened.status === 'refused') {
    return { status: 'refused', message: opened.refusal.message };
  }
  const { name, version, deckText } = opened.project;
  const latest = await readLatestJob(services.database, principal, projectId);
  if (latest !== null && isUnfinished(latest)) {
    return { status: 'refused', message: `A plan is already being written for this project, so nothing was started. To see it: ${JOB_COMMAND} status ${projectId}` };
  }
  const { versionNumber, versionId } = version;
  if (how.kind === 'stand-in') {
    return answerOf(await startPracticePlanJob(services, principal, { projectId, versionNumber, requestId: randomUUID() }));
  }
  const preview = await previewOrRefusal(deckText);
  if (typeof preview === 'string') {
    return { status: 'refused', message: preview };
  }
  const code = planCode({ versionId, previewDigest: preview.digest, latestJobId: latest?.id ?? null });
  if (how.kind === 'price') {
    return { status: 'price', lines: priceLines(preview, `version ${versionNumber} of ${quoted(name)}`, projectId, code) };
  }
  if (how.code !== code) {
    return { status: 'refused', message: `This code does not fit: the project or the price has changed, or the code was used already. Nothing was started or sent. To see the price and its code: ${JOB_COMMAND} plan ${projectId}` };
  }
  // With the code as the id, two equal commands at the same moment start one job.
  return answerOf(await startPlanJob(services, principal, { projectId, versionNumber, previewDigest: preview.digest, requestId: `cli-plan:${code}` }));
}

function answerOf(result: Awaited<ReturnType<typeof startPlanJob>>): PlanAnswer {
  return result.status === 'ok' ? { status: 'started', job: result.job } : { status: 'refused', message: result.refusal.message };
}

// A deck that is too large to plan, for example, is refused before there is a price.
async function previewOrRefusal(deckText: string): Promise<RunPreview | string> {
  try {
    return await previewPlanJob(deckText);
  } catch (error) {
    if (error instanceof PlanError) {
      return error.message;
    }
    throw error;
  }
}

function priceLines(preview: RunPreview, what: string, projectId: string, code: string): string[] {
  const requests = preview.stages.reduce((sum, stage) => sum + stage.requests, 0);
  const models = [...new Set(preview.stages.filter((stage) => stage.maxRequests > 0).map((stage) => stage.model))];
  return [
    `Planning ${what} sends about ${countOf(requests, 'request')} to ${models.join(' and ')}.`,
    `Estimate: ${usd(preview.expectedCostUsd)}. At most: ${usd(preview.maxCostUsd)}, for ${countOf(preview.maxRequests, 'request')}.`,
    'Nothing was sent.',
    `To approve this price and start: ${JOB_COMMAND} plan ${projectId} --confirm-cost ${code}`,
    `To practise for free, without a model: ${JOB_COMMAND} plan ${projectId} --stand-in`,
  ];
}
