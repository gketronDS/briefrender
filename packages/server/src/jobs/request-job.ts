// What a person can do with a job: start it, stop it, and let it go on. Each of these may be sent
// twice, by a second press or by a browser that got no answer, and then does nothing more.
import { StatementRefusedError } from '../db/database.ts';
import type { Database, SqlRunner } from '../db/database.ts';
import { withReconnects } from '../db/reconnecting.ts';
import { isUuid, requestSha256 } from '../db/run-mutation.ts';
import type { IdSource, Principal } from '../ports.ts';
import { CANNOT_BE_STORED } from '../projects/names.ts';
import { forgetReplies } from './end-job.ts';
import { COST_NOISE_USD, refusedJob } from './job-types.ts';
import type { JobBudget, JobResult, JobState, JobView, ResendPrice } from './job-types.ts';
import { readJobView } from './read-job.ts';

export interface JobRequest {
  kind: string;
  projectId: string | null;
  // Plain JSON. Whoever does this kind of job checks it.
  input: unknown;
  // Chosen by the page before it sends. The same id with the same content is the same request.
  requestId: string;
  // Null for work that costs nothing.
  budget: JobBudget | null;
}

const LONGEST_REQUEST_ID = 200;
const NO_BUDGET: JobBudget = { maxCostUsd: 0, maxRequests: 0 };
const NOT_FOUND = refusedJob('job_not_found', 'There is no such piece of work.');
const PROJECT_NOT_FOUND = refusedJob('project_not_found', 'There is no saved project with this id.');
const PROJECT_BUSY = refusedJob('project_has_job', 'Something else is still being done for this project. Nothing was started.');

export async function startJob(database: Database, ids: IdSource, principal: Principal, request: JobRequest): Promise<JobResult> {
  const { requestId, projectId } = request;
  if (requestId.length < 1 || requestId.length > LONGEST_REQUEST_ID || CANNOT_BE_STORED.test(requestId)) {
    return refusedJob('invalid_request_id', 'A request id must have 1 to 200 characters and none that cannot be stored. Nothing was started.');
  }
  if (projectId !== null && !isUuid(projectId)) {
    return PROJECT_NOT_FOUND;
  }
  const jobId = ids.newId();
  const start = (): Promise<JobResult> => refusingBrokenRules(() => database.write((sql) => insertJob(sql, principal, jobId, request)));
  const result = await start();
  // Of two equal requests at the same moment, the second can meet the rule about projects before
  // the one about requests. By now the first is saved, so a second look finds its job.
  return result === PROJECT_BUSY ? start() : result;
}

async function insertJob(sql: SqlRunner, principal: Principal, jobId: string, request: JobRequest): Promise<JobResult> {
  const { kind, projectId, requestId } = request;
  const { maxCostUsd, maxRequests } = request.budget ?? NO_BUDGET;
  const input = JSON.stringify(request.input);
  const contentSha256 = requestSha256(kind, [projectId?.toLowerCase() ?? null, input, maxCostUsd, maxRequests]);
  await sql.query(
    `INSERT INTO jobs (workspace_id, id, project_id, kind, actor, request_id, request_sha256, input, max_cost_usd, max_requests, state, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'queued', clock_timestamp(), clock_timestamp())
     ON CONFLICT ON CONSTRAINT jobs_request_is_new DO NOTHING`,
    [principal.workspaceId, jobId, projectId, kind, principal.actor, requestId, contentSha256, input, maxCostUsd, maxRequests],
  );
  // Either the row from above, or the one that an earlier request with this id has made.
  const [kept] = await sql.query<{ id: string; request_sha256: string }>(
    'SELECT id, request_sha256 FROM jobs WHERE workspace_id = $1 AND actor = $2 AND request_id = $3',
    [principal.workspaceId, principal.actor, requestId],
  );
  if (kept.request_sha256 !== contentSha256) {
    return refusedJob('request_reused', 'This request id was already used for different work, so nothing was started.');
  }
  return viewResult(await readJobView(sql, principal, kept.id));
}

// The database keeps these two rules, so they also hold between requests that arrive together.
async function refusingBrokenRules(work: () => Promise<JobResult>): Promise<JobResult> {
  try {
    return await withReconnects(work);
  } catch (error) {
    const rule = error instanceof StatementRefusedError ? error.constraint : null;
    if (rule === 'jobs_one_per_project') {
      return PROJECT_BUSY;
    }
    if (rule === 'jobs_workspace_id_project_id_fkey') {
      return PROJECT_NOT_FOUND;
    }
    throw error;
  }
}

function viewResult(job: JobView | null): JobResult {
  return job === null ? NOT_FOUND : { status: 'ok', job };
}

async function lockJob(sql: SqlRunner, principal: Principal, jobId: string): Promise<JobState | null> {
  const [job] = await sql.query<{ state: JobState }>('SELECT state FROM jobs WHERE workspace_id = $1 AND id = $2 FOR UPDATE', [principal.workspaceId, jobId]);
  return job?.state ?? null;
}

// Work that no worker has yet is over at once. A worker that has it is told, and stops when the
// request that is under way has its answer.
export async function cancelJob(database: Database, principal: Principal, jobId: string): Promise<JobResult> {
  if (!isUuid(jobId)) {
    return NOT_FOUND;
  }
  const values = [principal.workspaceId, jobId];
  return withReconnects(() => database.write(async (sql) => {
    const state = await lockJob(sql, principal, jobId);
    if (state === 'running') {
      await sql.query('UPDATE jobs SET cancel_requested_at = coalesce(cancel_requested_at, clock_timestamp()) WHERE workspace_id = $1 AND id = $2', values);
    }
    if (state === 'queued' || state === 'needs_input' || state === 'failed') {
      await sql.query(
        `UPDATE jobs SET state = 'cancelled', problem = NULL, updated_at = clock_timestamp(), ended_at = clock_timestamp()
         WHERE workspace_id = $1 AND id = $2`,
        values,
      );
      await forgetReplies(sql, principal.workspaceId, jobId);
    }
    return viewResult(await readJobView(sql, principal, jobId));
  }));
}

// Puts a job that failed, or that waits for the person, back in the queue. What was answered is
// not asked again. `approved` is what the person saw as `resend` and agreed to: it has to be the
// price as it is now, so an approval counts once, and the job's limits go up by exactly that.
export async function resumeJob(database: Database, principal: Principal, jobId: string, approved: ResendPrice): Promise<JobResult> {
  if (!isUuid(jobId)) {
    return NOT_FOUND;
  }
  return refusingBrokenRules(() => database.write((sql) => putBackInQueue(sql, principal, jobId, approved)));
}

async function putBackInQueue(sql: SqlRunner, principal: Principal, jobId: string, approved: ResendPrice): Promise<JobResult> {
  const state = await lockJob(sql, principal, jobId);
  const job = await readJobView(sql, principal, jobId);
  if (state === null || job === null) {
    return NOT_FOUND;
  }
  if (state === 'queued' || state === 'running') {
    return { status: 'ok', job };
  }
  if (state === 'succeeded' || state === 'cancelled') {
    return refusedJob('cannot_resume', 'This work has ended, so it cannot go on. Nothing was started.');
  }
  const { resend } = job;
  const isSamePrice = approved.attempt === resend.attempt && approved.requests === resend.requests && Math.abs(approved.atMostUsd - resend.atMostUsd) <= COST_NOISE_USD;
  if (!isSamePrice) {
    return refusedJob('resend_price_changed', 'What would be sent again has changed since the price was shown. Nothing was sent.');
  }
  const values = [principal.workspaceId, jobId];
  await sql.query(
    `UPDATE jobs SET state = 'queued', problem = NULL, takeovers = 0, updated_at = clock_timestamp(),
       max_requests = max_requests + resend.requests, max_cost_usd = max_cost_usd + resend.cost
     FROM (SELECT count(*)::integer AS requests, coalesce(sum(ceiling_usd), 0) AS cost FROM job_model_calls
       WHERE workspace_id = $1 AND job_id = $2 AND state <> 'answered' AND NOT is_released) AS resend
     WHERE workspace_id = $1 AND id = $2`,
    values,
  );
  await sql.query("UPDATE job_model_calls SET is_released = true WHERE workspace_id = $1 AND job_id = $2 AND state <> 'answered' AND NOT is_released", values);
  return viewResult(await readJobView(sql, principal, jobId));
}
