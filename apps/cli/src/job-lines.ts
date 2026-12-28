// What the `job` commands say about a job.
import type { JobProgress, JobState, JobView } from '../../../packages/server/src/jobs/job-types.ts';
import { PRACTICE_PLAN_JOB } from '../../orchestrator/jobs/practice-plan-job.ts';
import { resendCode } from './job-approval.ts';

export const JOB_COMMAND = 'npm run cli -- job';
export const WORKER_ADVICE = `A worker has to be running. To start one, in another terminal: ${JOB_COMMAND} work`;

const STATE_WORDS: Readonly<Record<JobState, string>> = {
  queued: 'waiting for a worker',
  running: 'being done',
  needs_input: 'waiting for your answer',
  succeeded: 'done',
  failed: 'not finished',
  cancelled: 'stopped',
};
const STEP_WORDS: Readonly<Record<JobProgress['steps'][number]['state'], string>> = { done: 'done', running: 'now', failed: 'failed', waiting: 'to do' };

export function usd(amount: number): string {
  return `$${amount.toFixed(4)}`;
}

export function countOf(count: number, thing: string): string {
  return `${count} ${thing}${count === 1 ? '' : 's'}`;
}

export function isUnfinished({ state }: JobView): boolean {
  return state === 'queued' || state === 'running' || state === 'needs_input';
}

export function statusLines(job: JobView): string[] {
  const isAtWork = job.state === 'running';
  const steps = (job.progress?.steps ?? []).map(({ label, state }) => {
    // The step that was under way when the job ended or was put back.
    const word = state === 'running' && !isAtWork ? 'begun' : STEP_WORDS[state];
    return `  ${word.padEnd(6)}  ${label}`;
  });
  return [stateLine(job), ...steps, ...endingLines(job)];
}

function stateLine(job: JobView): string {
  const name = job.kind === PRACTICE_PLAN_JOB ? 'Plan (free practice run)' : 'Plan';
  return `${name}: ${job.isStopping ? 'stopping' : STATE_WORDS[job.state]}.`;
}

// What it cost, what went wrong, and what the person can do now.
export function endingLines(job: JobView): string[] {
  return [...costLines(job), ...(job.problem?.messages ?? []), ...nextLines(job)];
}

function costLines({ cost, budget }: JobView): string[] {
  if (cost.requestsSent === 0) {
    return [];
  }
  const spent = cost.atMostUsd > cost.knownUsd ? `between ${usd(cost.knownUsd)} and ${usd(cost.atMostUsd)}` : usd(cost.knownUsd);
  return [`Sent ${countOf(cost.requestsSent, 'AI request')} for ${spent}, of ${usd(budget.maxCostUsd)} approved.`];
}

function nextLines(job: JobView): string[] {
  switch (job.state) {
    case 'queued':
      return [WORKER_ADVICE];
    case 'succeeded':
      return savedLines(job);
    case 'failed':
    case 'needs_input':
      return resumeLines(job);
    default:
      return [];
  }
}

function savedLines({ projectId, result }: JobView): string[] {
  const { versionNumber } = result as { versionNumber: number };
  return [`The plan is saved as version ${versionNumber}. To open it: npm run cli -- project open ${projectId} --out <new folder>`];
}

export function resumeLines(job: JobView): string[] {
  const { projectId, resend } = job;
  const resume = `${JOB_COMMAND} resume ${projectId}`;
  if (resend.requests === 0) {
    return [`To go on from what was already answered: ${resume}`];
  }
  return [
    `Going on sends ${countOf(resend.requests, 'request')} again, for up to ${usd(resend.atMostUsd)} more than you have approved.`,
    `To agree and go on: ${resume} --confirm-cost ${resendCode(job)}`,
    `To give up: ${JOB_COMMAND} stop ${projectId}`,
  ];
}
