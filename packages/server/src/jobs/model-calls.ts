// The record that keeps a job from paying twice for one AI request. openCall writes that a request
// is about to be sent, and only then is it sent; settleCall writes what came back.
//
// No record can make "send" and "write down" one step. When a worker dies between the two, nobody
// can know whether the request was paid for. Such a request is never sent again by itself.
import type { Database, SqlRunner } from '../db/database.ts';
import { withPatience, withReconnects } from '../db/reconnecting.ts';
import { COST_NOISE_USD } from './job-types.ts';
import type { JobClaim } from './job-types.ts';

export interface CallToOpen {
  // Chosen by the caller, so that openCall can be repeated after a lost reply.
  callId: string;
  // The hash of the exact request. Equal requests of one job are one request.
  requestSha256: string;
  label: string;
  model: string;
  ceilingUsd: number;
}

export type OpenedCall =
  // Written down; it may be sent now.
  | { kind: 'send' }
  // It was answered before, perhaps to a worker that has died since.
  | { kind: 'answered'; answer: unknown }
  | { kind: 'failed'; answer: unknown }
  // It was sent before, and what became of it is not known.
  | { kind: 'uncertain' }
  | { kind: 'over_budget'; maxCostUsd: number; maxRequests: number }
  // The job was cancelled, or belongs to another worker.
  | { kind: 'stopped' };

export type CallOutcome =
  // `costUsd` is null when it is not known.
  | { kind: 'answered' | 'failed'; costUsd: number | null; answer: unknown }
  | { kind: 'unknown' }
  // It never left this computer.
  | { kind: 'not_sent' };

// What a job's work uses to record its requests; see callRecordOf.
export interface CallRecord {
  open(call: CallToOpen): Promise<OpenedCall>;
  settle(callId: string, outcome: CallOutcome): Promise<void>;
}

const WAITS_TO_SETTLE_MS = [0, 200, 1_000, 5_000, 20_000, 30_000, 30_000];

interface CallRow {
  id: string;
  state: 'sent' | 'unknown' | 'answered' | 'failed';
  is_released: boolean;
  answer: string | null;
}

export function callRecordOf(database: Database, claim: JobClaim): CallRecord {
  return {
    open: (call) => openCall(database, claim, call),
    settle: (callId, outcome) => settleCall(database, claim, callId, outcome),
  };
}

export function openCall(database: Database, claim: JobClaim, call: CallToOpen): Promise<OpenedCall> {
  return withReconnects(() => database.write((sql) => openUnderLock(sql, claim, call)));
}

async function openUnderLock(sql: SqlRunner, { principal, jobId, attempt }: JobClaim, call: CallToOpen): Promise<OpenedCall> {
  const key = [principal.workspaceId, jobId];
  // The lock makes requests of one job take turns here, so two of them cannot both fit into a
  // budget that has room for one.
  const [job] = await sql.query<{ max_cost_usd: number; max_requests: number }>(
    `SELECT max_cost_usd::float8 AS max_cost_usd, max_requests FROM jobs
     WHERE workspace_id = $1 AND id = $2 AND attempt = $3 AND state = 'running' AND cancel_requested_at IS NULL FOR UPDATE`,
    [...key, attempt],
  );
  if (job === undefined) {
    return { kind: 'stopped' };
  }
  const earlier = await findEarlier(sql, key, call);
  if (earlier !== null) {
    return earlier;
  }
  const [spent] = await sql.query<{ requests: number; usd: number }>(
    'SELECT count(*)::integer AS requests, coalesce(sum(charged_usd), 0)::float8 AS usd FROM job_model_calls WHERE workspace_id = $1 AND job_id = $2',
    key,
  );
  const fits = spent.requests + 1 <= job.max_requests && spent.usd + call.ceilingUsd <= job.max_cost_usd + COST_NOISE_USD;
  if (!fits) {
    return { kind: 'over_budget', maxCostUsd: job.max_cost_usd, maxRequests: job.max_requests };
  }
  await sql.query(
    `INSERT INTO job_model_calls (workspace_id, job_id, id, request_sha256, label, model, state, ceiling_usd, charged_usd, is_cost_known, sent_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'sent', $7, $7, false, clock_timestamp())`,
    [...key, call.callId, call.requestSha256, call.label, call.model, call.ceilingUsd],
  );
  return { kind: 'send' };
}

async function findEarlier(sql: SqlRunner, key: string[], call: CallToOpen): Promise<OpenedCall | null> {
  const rows = await sql.query<CallRow>(
    'SELECT id, state, is_released, answer::text AS answer FROM job_model_calls WHERE workspace_id = $1 AND job_id = $2 AND request_sha256 = $3',
    [...key, call.requestSha256],
  );
  // Also one that was released: its answer may have come late, and is as good as a new one.
  const answered = rows.find((row) => row.state === 'answered');
  if (answered !== undefined) {
    return { kind: 'answered', answer: JSON.parse(answered.answer ?? 'null') };
  }
  const open = rows.find((row) => !row.is_released);
  if (open === undefined) {
    return null;
  }
  if (open.state === 'failed') {
    return { kind: 'failed', answer: JSON.parse(open.answer ?? 'null') };
  }
  // Our own row: this is a repeat after a lost COMMIT, and nothing was sent yet.
  return open.id === call.callId ? { kind: 'send' } : { kind: 'uncertain' };
}

// Not checked against the attempt number: an answer that was paid for is worth keeping, also when
// it reaches a worker that has lost the job. A database that is starting again, or a lock
// that somebody holds, gets about a minute.
// After that this throws, and the row still says 'sent', so the request counts as uncertain.
export async function settleCall(database: Database, { principal, jobId }: JobClaim, callId: string, outcome: CallOutcome, waitsMs = WAITS_TO_SETTLE_MS): Promise<void> {
  const key = [principal.workspaceId, jobId, callId];
  await withPatience(waitsMs, () => database.write(async (sql) => {
    if (outcome.kind === 'not_sent') {
      await sql.query("DELETE FROM job_model_calls WHERE workspace_id = $1 AND job_id = $2 AND id = $3 AND state = 'sent'", key);
      return;
    }
    if (outcome.kind === 'unknown') {
      await sql.query("UPDATE job_model_calls SET state = 'unknown', settled_at = clock_timestamp() WHERE workspace_id = $1 AND job_id = $2 AND id = $3 AND state = 'sent'", key);
      return;
    }
    // Locked, so that the job cannot end between reading its state here and keeping the reply.
    const [job] = await sql.query<{ state: string }>('SELECT state FROM jobs WHERE workspace_id = $1 AND id = $2 FOR UPDATE', key.slice(0, 2));
    const isOver = job === undefined || job.state === 'succeeded' || job.state === 'cancelled';
    await sql.query(
      `UPDATE job_model_calls SET state = $4, answer = $5, charged_usd = coalesce($6::numeric, charged_usd), is_cost_known = $6::numeric IS NOT NULL,
         settled_at = clock_timestamp()
       WHERE workspace_id = $1 AND job_id = $2 AND id = $3 AND state = 'sent'`,
      [...key, outcome.kind, isOver ? null : JSON.stringify(outcome.answer), outcome.costUsd],
    );
  }));
}
