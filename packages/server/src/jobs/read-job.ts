// Where a job stands. A page asks this again and again, also a page that was closed meanwhile.
import type { Database, SqlRunner } from '../db/database.ts';
import { withReconnects } from '../db/reconnecting.ts';
import { isUuid } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import type { JobProblem, JobProgress, JobState, JobView } from './job-types.ts';

interface JobRow {
  id: string;
  kind: string;
  project_id: string | null;
  state: JobState;
  progress: string | null;
  is_stopping: boolean;
  is_abandoned: boolean;
  attempt: number;
  result: string | null;
  problem: string | null;
  max_cost_usd: number;
  max_requests: number;
  requests_sent: number;
  known_usd: number;
  at_most_usd: number;
  resend_requests: number;
  resend_usd: number;
  created_at: Date;
  ended_at: Date | null;
}

// Null when there is no such job in this workspace.
export async function readJob(database: Database, principal: Principal, jobId: string): Promise<JobView | null> {
  if (!isUuid(jobId)) {
    return null;
  }
  return withReconnects(() => database.readSnapshot((sql) => readJobView(sql, principal, jobId)));
}

// The newest job of a project, so that a page opened later finds the work that goes on.
export async function readLatestJob(database: Database, principal: Principal, projectId: string): Promise<JobView | null> {
  if (!isUuid(projectId)) {
    return null;
  }
  return withReconnects(() => database.readSnapshot(async (sql) => {
    const [latest] = await sql.query<{ id: string }>(
      'SELECT id FROM jobs WHERE workspace_id = $1 AND project_id = $2 ORDER BY created_at DESC, id DESC LIMIT 1',
      [principal.workspaceId, projectId],
    );
    return latest === undefined ? null : readJobView(sql, principal, latest.id);
  }));
}

export async function readJobView(sql: SqlRunner, principal: Principal, jobId: string): Promise<JobView | null> {
  const [row] = await sql.query<JobRow>(
    `SELECT job.id, job.attempt, job.kind, job.project_id, job.state, job.progress::text AS progress, job.result::text AS result, job.problem::text AS problem,
       job.state = 'running' AND job.cancel_requested_at IS NOT NULL AS is_stopping,
       job.state = 'running' AND job.lease_until < clock_timestamp() AS is_abandoned,
       job.max_cost_usd::float8 AS max_cost_usd, job.max_requests, job.created_at, job.ended_at,
       calls.requests_sent, calls.known_usd, calls.at_most_usd, calls.resend_requests, calls.resend_usd
     FROM jobs AS job
     CROSS JOIN LATERAL (
       SELECT count(*)::integer AS requests_sent,
         coalesce(sum(charged_usd) FILTER (WHERE is_cost_known), 0)::float8 AS known_usd,
         coalesce(sum(charged_usd), 0)::float8 AS at_most_usd,
         (count(*) FILTER (WHERE state <> 'answered' AND NOT is_released))::integer AS resend_requests,
         coalesce(sum(ceiling_usd) FILTER (WHERE state <> 'answered' AND NOT is_released), 0)::float8 AS resend_usd
       FROM job_model_calls AS call WHERE call.workspace_id = job.workspace_id AND call.job_id = job.id
     ) AS calls
     WHERE job.workspace_id = $1 AND job.id = $2`,
    [principal.workspaceId, jobId],
  );
  return row === undefined ? null : viewOf(row);
}

function viewOf(row: JobRow): JobView {
  // While a worker is busy, a request without an answer is simply under way.
  const canResume = row.state === 'needs_input' || row.state === 'failed';
  return {
    id: row.id,
    kind: row.kind,
    projectId: row.project_id,
    state: row.state,
    progress: row.progress === null ? null : (JSON.parse(row.progress) as JobProgress),
    isStopping: row.is_stopping,
    isAbandoned: row.is_abandoned,
    result: row.result === null ? null : JSON.parse(row.result),
    problem: row.problem === null ? null : (JSON.parse(row.problem) as JobProblem),
    budget: { maxCostUsd: row.max_cost_usd, maxRequests: row.max_requests },
    cost: { requestsSent: row.requests_sent, knownUsd: row.known_usd, atMostUsd: row.at_most_usd },
    resend: { attempt: row.attempt, requests: canResume ? row.resend_requests : 0, atMostUsd: canResume ? row.resend_usd : 0 },
    createdAt: row.created_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? null,
  };
}
