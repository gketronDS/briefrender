// How a worker takes a job and keeps it. A worker that goes silent loses the job when its lease
// runs out. That is only a guess that it has died, so the attempt number decides who may write.
// All times are the database's own: the clocks of two computers never agree.
import type { Database, SqlRunner } from '../db/database.ts';
import { endLockedJob } from './end-job.ts';
import type { ClaimedJob, JobClaim, JobProgress } from './job-types.ts';

// After this many workers went silent over one job, the job is probably what ends them.
export const MAX_TAKEOVERS = 3;

interface FreeJobRow {
  workspace_id: string;
  id: string;
  actor: string;
  kind: string;
  project_id: string | null;
  input: string;
  max_cost_usd: number;
  max_requests: number;
  attempt: number;
  takeovers: number;
  was_running: boolean;
  is_cancelled: boolean;
}

// The oldest free job of these kinds, or null. SKIP LOCKED lets two workers look at the same
// moment without waiting for each other or getting the same row.
export function claimNextJob(database: Database, kinds: readonly string[], leaseMs: number): Promise<ClaimedJob | null> {
  return database.write(async (sql) => {
    for (;;) {
      const [free] = await sql.query<FreeJobRow>(
        `SELECT workspace_id, id, actor, kind, project_id, input::text AS input, max_cost_usd::float8 AS max_cost_usd, max_requests,
           attempt, takeovers, state = 'running' AS was_running, cancel_requested_at IS NOT NULL AS is_cancelled
         FROM jobs
         WHERE kind = ANY($1) AND (state = 'queued' OR (state = 'running' AND lease_until < clock_timestamp()))
         ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [kinds],
      );
      if (free === undefined) {
        return null;
      }
      const claimed = await takeOrEnd(sql, free, leaseMs);
      if (claimed !== null) {
        return claimed;
      }
    }
  });
}

// Null when the job is not to be done any more; it has then been ended, and is not found again.
async function takeOrEnd(sql: SqlRunner, free: FreeJobRow, leaseMs: number): Promise<ClaimedJob | null> {
  const principal = { workspaceId: free.workspace_id, actor: free.actor };
  const takeovers = free.takeovers + (free.was_running ? 1 : 0);
  if (free.was_running && free.is_cancelled) {
    await endLockedJob(sql, principal.workspaceId, free.id, { kind: 'cancelled' });
    return null;
  }
  if (takeovers >= MAX_TAKEOVERS) {
    const message = `The program that did this work stopped ${MAX_TAKEOVERS} times before it was finished. What was already answered is kept.`;
    await endLockedJob(sql, principal.workspaceId, free.id, { kind: 'failed', problem: { code: 'worker_stopped', messages: [message] } });
    return null;
  }
  const attempt = free.attempt + 1;
  await sql.query(
    `UPDATE jobs SET state = 'running', attempt = $3, takeovers = $4, updated_at = clock_timestamp(),
       lease_until = clock_timestamp() + $5 * interval '1 millisecond'
     WHERE workspace_id = $1 AND id = $2`,
    [free.workspace_id, free.id, attempt, takeovers, leaseMs],
  );
  return {
    principal,
    jobId: free.id,
    attempt,
    kind: free.kind,
    projectId: free.project_id,
    input: JSON.parse(free.input),
    budget: { maxCostUsd: free.max_cost_usd, maxRequests: free.max_requests },
  };
}

export type ClaimState = 'held' | 'cancelled' | 'lost';

// The worker's sign of life. Gives 'lost' when another worker has the job, or when the job is
// gone because its project was erased.
export function renewClaim(database: Database, claim: JobClaim, leaseMs: number): Promise<ClaimState> {
  return changeOwnJob(database, claim, "lease_until = clock_timestamp() + $4 * interval '1 millisecond'", leaseMs);
}

export function saveProgress(database: Database, claim: JobClaim, progress: JobProgress): Promise<ClaimState> {
  return changeOwnJob(database, claim, 'progress = $4, updated_at = clock_timestamp()', JSON.stringify(progress));
}

async function changeOwnJob(database: Database, { principal, jobId, attempt }: JobClaim, change: string, value: unknown): Promise<ClaimState> {
  const [own] = await database.write((sql) => sql.query<{ is_cancelled: boolean }>(
    `UPDATE jobs SET ${change} WHERE workspace_id = $1 AND id = $2 AND attempt = $3 AND state = 'running'
     RETURNING cancel_requested_at IS NOT NULL AS is_cancelled`,
    [principal.workspaceId, jobId, attempt, value],
  ));
  if (own === undefined) {
    return 'lost';
  }
  return own.is_cancelled ? 'cancelled' : 'held';
}
