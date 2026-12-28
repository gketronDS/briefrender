// What a job is, for the pages that start and follow one and for the worker that does it.
// docs/background-jobs.md describes the states and how one leads to another.
import type { Principal } from '../ports.ts';

export type JobState = 'queued' | 'running' | 'needs_input' | 'succeeded' | 'failed' | 'cancelled';

// The most that a person has agreed to pay for one job.
export interface JobBudget {
  maxCostUsd: number;
  maxRequests: number;
}

// Requests whose answer is missing. Going on means sending them again, and paying again for those
// that were paid for already.
export interface ResendPrice {
  // Makes this price good for one approval: the number goes up when the job is taken again. The
  // same failure can happen twice at the same price, and each needs a yes of its own.
  attempt: number;
  requests: number;
  atMostUsd: number;
}

// How far the work is. `detail` is one sentence about the step that is under way.
export interface JobProgress {
  steps: { label: string; state: 'waiting' | 'running' | 'done' | 'failed' }[];
  detail: string | null;
}

export interface JobProblem {
  code: string;
  // Sentences for the page.
  messages: readonly string[];
}

export interface JobView {
  id: string;
  kind: string;
  projectId: string | null;
  state: JobState;
  progress: JobProgress | null;
  // The person has asked to stop, and the worker has not stopped yet.
  isStopping: boolean;
  // The worker has given no sign of life for too long. The job goes on when another one takes it.
  isAbandoned: boolean;
  result: unknown;
  problem: JobProblem | null;
  budget: JobBudget;
  // `atMostUsd` also counts the requests whose cost is not known, each at the most it can cost.
  cost: { requestsSent: number; knownUsd: number; atMostUsd: number };
  // What resumeJob has to be given. Nothing is sent again when `requests` is 0.
  resend: ResendPrice;
  createdAt: string;
  endedAt: string | null;
}

export type JobRefusalCode =
  | 'job_not_found'
  | 'project_not_found'
  | 'project_has_job'
  | 'request_reused'
  | 'invalid_request_id'
  | 'cannot_resume'
  | 'resend_price_changed';

export interface JobRefusal {
  code: JobRefusalCode;
  message: string;
}

export type JobResult = { status: 'ok'; job: JobView } | { status: 'refused'; refusal: JobRefusal };

export function refusedJob(code: JobRefusalCode, message: string): JobResult {
  return { status: 'refused', refusal: { code, message } };
}

// A worker's right to a job. It ends as soon as another worker takes the job, because that one
// gets a higher attempt number; every change a worker makes is checked against it.
export interface JobClaim {
  principal: Principal;
  jobId: string;
  attempt: number;
}

export interface ClaimedJob extends JobClaim {
  kind: string;
  projectId: string | null;
  input: unknown;
  budget: JobBudget;
}

// The costs are added up here in decimal and by the price preview in binary, so the two can differ
// in the last digits. The smallest real price is far larger than this.
export const COST_NOISE_USD = 1e-9;
