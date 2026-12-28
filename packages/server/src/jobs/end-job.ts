// How a worker lets go of a job: finished, failed, stopped, or put back for another worker.
import type { Database, SqlRunner } from '../db/database.ts';
import { withReconnects } from '../db/reconnecting.ts';
import type { JobClaim, JobProblem, JobState } from './job-types.ts';

export type JobEnding =
  | { kind: 'succeeded'; result: unknown }
  | { kind: 'failed'; problem: JobProblem }
  | { kind: 'cancelled' }
  // The worker is being shut down. Another one goes on.
  | { kind: 'released' };

const PAID_WITHOUT_ANSWER: JobProblem = {
  code: 'answer_missing',
  messages: ['An AI request was sent and its answer never arrived, so it may have been paid for. It is not sent again unless you agree.'],
};

// Gives the new state, or null when the job no longer belongs to this worker: then its work counts
// for nothing. Safe to repeat after a lost reply.
export function endJob(database: Database, claim: JobClaim, ending: JobEnding): Promise<JobState | null> {
  const { principal, jobId, attempt } = claim;
  return withReconnects(() => database.write(async (sql) => {
    const [job] = await sql.query<{ state: JobState; attempt: number; is_cancelled: boolean }>(
      'SELECT state, attempt, cancel_requested_at IS NOT NULL AS is_cancelled FROM jobs WHERE workspace_id = $1 AND id = $2 FOR UPDATE',
      [principal.workspaceId, jobId],
    );
    if (job === undefined || job.attempt !== attempt) {
      return null;
    }
    // Not running, with our number: an earlier try of this same call was saved.
    if (job.state !== 'running') {
      return job.state;
    }
    // Work that was finished before it noticed the request to stop is kept.
    const wasStopped = job.is_cancelled && ending.kind !== 'succeeded';
    return endLockedJob(sql, principal.workspaceId, jobId, wasStopped ? { kind: 'cancelled' } : ending);
  }));
}

// The caller has locked the row and knows that it may change it.
export async function endLockedJob(sql: SqlRunner, workspaceId: string, jobId: string, ending: JobEnding): Promise<JobState> {
  const { state, problem } = await stateAfter(sql, workspaceId, jobId, ending);
  const result = ending.kind === 'succeeded' ? JSON.stringify(ending.result ?? null) : null;
  const hasEnded = state === 'succeeded' || state === 'cancelled';
  await sql.query(
    `UPDATE jobs SET state = $3, result = $4, problem = $5, lease_until = NULL, cancel_requested_at = NULL, updated_at = clock_timestamp(),
       ended_at = CASE WHEN $6 THEN clock_timestamp() END
     WHERE workspace_id = $1 AND id = $2`,
    [workspaceId, jobId, state, result, problem === null ? null : JSON.stringify(problem), hasEnded],
  );
  if (hasEnded) {
    await forgetReplies(sql, workspaceId, jobId);
  }
  return state;
}

async function stateAfter(sql: SqlRunner, workspaceId: string, jobId: string, ending: JobEnding): Promise<{ state: JobState; problem: JobProblem | null }> {
  if (ending.kind === 'released') {
    return { state: 'queued', problem: null };
  }
  if (ending.kind !== 'failed') {
    return { state: ending.kind, problem: null };
  }
  // Whatever error came out in the end, this is the reason that the person has to know.
  const missing = await sql.query(
    "SELECT 1 FROM job_model_calls WHERE workspace_id = $1 AND job_id = $2 AND state IN ('sent', 'unknown') AND NOT is_released LIMIT 1",
    [workspaceId, jobId],
  );
  return missing.length > 0 ? { state: 'needs_input', problem: PAID_WITHOUT_ANSWER } : { state: 'failed', problem: ending.problem };
}

// The replies hold the customer's words, and nobody needs them once the job is over. What each
// request cost stays.
export async function forgetReplies(sql: SqlRunner, workspaceId: string, jobId: string): Promise<void> {
  await sql.query('UPDATE job_model_calls SET answer = NULL WHERE workspace_id = $1 AND job_id = $2 AND answer IS NOT NULL', [workspaceId, jobId]);
}
