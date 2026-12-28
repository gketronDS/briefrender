// Shortcuts for tests of jobs.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Database } from '../db/database.ts';
import { claimNextJob } from '../jobs/claim-job.ts';
import type { ClaimedJob, JobResult, JobView } from '../jobs/job-types.ts';
import type { CallToOpen } from '../jobs/model-calls.ts';
import { startJob } from '../jobs/request-job.ts';
import type { JobRequest } from '../jobs/request-job.ts';
import { LOCAL_PRINCIPAL } from '../ports.ts';

const LEASE_MS = 60_000;

export function jobRequest(changes: Partial<JobRequest> = {}): JobRequest {
  return { kind: 'test', projectId: null, input: { size: 3 }, requestId: randomUUID(), budget: { maxCostUsd: 1, maxRequests: 4 }, ...changes };
}

export function viewOf(result: JobResult): JobView {
  assert.ok(result.status === 'ok', JSON.stringify(result));
  return result.job;
}

export function refusalOf(result: JobResult): string {
  assert.ok(result.status === 'refused', JSON.stringify(result));
  return result.refusal.code;
}

export async function startSampleJob(database: Database, changes: Partial<JobRequest> = {}): Promise<JobView> {
  return viewOf(await startJob(database, { newId: randomUUID }, LOCAL_PRINCIPAL, jobRequest(changes)));
}

export async function claimSampleJob(database: Database, kind = 'test'): Promise<ClaimedJob> {
  const job = await claimNextJob(database, [kind], LEASE_MS);
  assert.ok(job !== null, 'there was no job to take');
  return job;
}

// As if the worker had been silent for longer than its lease.
export async function letLeaseRunOut(database: Database, jobId: string): Promise<void> {
  await database.write((sql) => sql.query("UPDATE jobs SET lease_until = now() - interval '1 second' WHERE id = $1 AND state = 'running'", [jobId]));
}

export function callToOpen(name: string, changes: Partial<CallToOpen> = {}): CallToOpen {
  const requestSha256 = Buffer.from(name).toString('hex').padEnd(64, '0');
  return { callId: randomUUID(), requestSha256, label: name, model: 'claude-test', ceilingUsd: 0.3, ...changes };
}
