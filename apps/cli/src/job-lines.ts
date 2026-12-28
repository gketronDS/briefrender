// What the `job` commands say about a job.
import type { JobProgress, JobState, JobView } from '../../../packages/server/src/jobs/job-types.ts';
import { NEEDS_NEW_JOB } from '../../orchestrator/jobs/plan-job.ts';
import { PRACTICE_PLAN_JOB } from '../../orchestrator/jobs/practice-plan-job.ts';
import { NextVersionRefSchema } from '../../../packages/server/src/projects/version-ref.ts';
import { resendCode } from './job-approval.ts';

export const JOB_COMMAND = 'npm run cli -- job';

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

// For what a person approves: never shown lower than it is. The small part taken off first keeps
// 0.3 from becoming 0.3001, because a computer holds it as slightly more.
export function atMostUsd(amount: number): string {
  return usd(Math.ceil(amount * 10_000 - 1e-6) / 10_000);
}

export function countOf(count: number, thing: string): string {
  return `${count} ${thing}${count === 1 ? '' : 's'}`;
}

export function isGoingOn({ state }: JobView): boolean {
  return state === 'queued' || state === 'running';
}

// Whether `resume` can help.
export function canGoOn({ state, problem }: JobView): boolean {
  return state === 'needs_input' || (state === 'failed' && !NEEDS_NEW_JOB.has(problem?.code ?? ''));
}

export function workerAdvice({ kind }: JobView): string {
  const worker = kind === PRACTICE_PLAN_JOB ? 'A worker' : 'A worker that has ANTHROPIC_API_KEY set';
  return `${worker} has to be running. To start one, in another terminal: ${JOB_COMMAND} work`;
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
  if (job.isAbandoned) {
    return `${name}: begun, but its worker has gone silent.`;
  }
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
      return [workerAdvice(job)];
    case 'running':
      return job.isAbandoned ? [workerAdvice(job)] : [];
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
  const { versionNumber } = NextVersionRefSchema.parse(result);
  return [`The plan is saved as version ${versionNumber}. To open it: npm run cli -- project open ${projectId} --version ${versionNumber} --out <new folder>`];
}

export function resumeLines(job: JobView): string[] {
  const { projectId, resend, cost } = job;
  if (!canGoOn(job)) {
    return [`Going on cannot help. To start again: ${JOB_COMMAND} plan ${projectId}`];
  }
  const resume = `${JOB_COMMAND} resume ${projectId}`;
  if (cost.requestsSent === 0) {
    return [`To try again: ${resume}`];
  }
  const giveUp = `To give up, also what was already answered: ${JOB_COMMAND} stop ${projectId}`;
  if (resend.requests === 0) {
    return [`To go on from what was already answered: ${resume}`, giveUp];
  }
  return [
    `Going on sends ${countOf(resend.requests, 'request')} again, for up to ${atMostUsd(resend.atMostUsd)} more than you have approved.`,
    `To agree and go on: ${resume} --confirm-cost ${resendCode(job)}`,
    giveUp,
  ];
}
