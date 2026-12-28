// On what a video is made: the one free video of the person who starts it, or the plan of the
// workspace. These run inside the transaction of whoever starts, finishes or gives up a video, so
// that both happen or neither does. None of them asks Stripe anything.
import type { SqlRunner } from '../db/database.ts';
import { countPlanVideos, lockBillingAccount, readSubscriptions } from './billing-rows.ts';
import { refused } from './billing-services.ts';
import type { BillingPrincipal, Refused } from './billing-services.ts';
import type { CommercialPolicy } from './commercial-policy.ts';
import type { PaymentMode } from './payment-service.ts';
import { entitlementOf } from './entitlement.ts';
import type { Entitlement, PlanEntitlement } from './entitlement.ts';

export interface VideoFunding {
  source: 'free' | 'plan';
  // Handed back when the video is finished or given up. An old number no longer counts.
  generation: number;
  // A finished video may be corrected and made again; that is still the same video.
  isCompleted: boolean;
}

export type FundingResult = { status: 'funded'; funding: VideoFunding } | Refused;

export interface FundingRequest {
  principal: BillingPrincipal;
  projectId: string;
  policy: CommercialPolicy;
  paymentMode: PaymentMode;
  now: Date;
}

interface FundingRow {
  source: 'free' | 'plan';
  generation: number;
  state: 'reserved' | 'completed' | 'released';
}

// Call this before anything that costs money, in the transaction that starts the work. Asking
// again for the same project gives the same answer and counts nothing twice.
export async function reserveVideo(sql: SqlRunner, request: FundingRequest): Promise<FundingResult> {
  const { principal, projectId, policy, paymentMode, now } = request;
  await lockBillingAccount(sql, principal.workspaceId, now);
  const entitlement = entitlementOf(await readSubscriptions(sql, principal.workspaceId, paymentMode), policy, now);
  const newest = await readNewestFunding(sql, principal.workspaceId, projectId);
  if (newest !== null && newest.state !== 'released') {
    return continueVideo(newest, entitlement);
  }
  const generation = (newest?.generation ?? 0) + 1;
  switch (entitlement.kind) {
    case 'plan':
      return reserveOnPlan(sql, request, entitlement, generation);
    // The company's unpaid bill is never quietly passed on to somebody's own free video.
    case 'payment_problem':
      return paymentProblem();
    case 'plan_not_recognised':
      return notRecognised();
    case 'none':
      return reserveFreeVideo(sql, request, generation);
  }
}

function continueVideo(row: FundingRow, entitlement: Entitlement): FundingResult {
  if (row.source === 'plan' && entitlement.kind === 'payment_problem') {
    return paymentProblem();
  }
  if (row.source === 'plan' && entitlement.kind === 'plan_not_recognised') {
    return notRecognised();
  }
  if (row.source === 'plan' && entitlement.kind === 'none') {
    return refused('plan_needed', 'This video was made on a plan that has ended. Choose a plan to go on with it. What you have is still here.');
  }
  return { status: 'funded', funding: { source: row.source, generation: row.generation, isCompleted: row.state === 'completed' } };
}

async function reserveOnPlan(
  sql: SqlRunner, request: FundingRequest, { plan, countedFrom }: PlanEntitlement, generation: number,
): Promise<FundingResult> {
  const used = await countPlanVideos(sql, request.principal.workspaceId, countedFrom);
  if (used >= plan.videosPerPeriod) {
    return refused('plan_limit_reached', `All ${plan.videosPerPeriod} new videos of this period are used. Videos you already have can still be changed.`);
  }
  await insertFunding(sql, request, { source: 'plan', planKey: plan.key, generation });
  return { status: 'funded', funding: { source: 'plan', generation, isCompleted: false } };
}

async function reserveFreeVideo(sql: SqlRunner, request: FundingRequest, generation: number): Promise<FundingResult> {
  const { accountId } = request.principal;
  await lockFreeVideo(sql, accountId);
  const state = await readFreeVideo(sql, accountId);
  if (state === 'completed') {
    return refused('free_video_used', 'Your free video is finished. Choose a plan to make another one. You can still change the first.');
  }
  if (state === 'reserved') {
    return refused('free_video_in_progress', 'You have already begun your free video. Finish that one, or choose a plan to make more.');
  }
  await insertFunding(sql, request, { source: 'free', planKey: null, generation });
  return { status: 'funded', funding: { source: 'free', generation, isCompleted: false } };
}

// The same person can start a video in two workspaces at once, which lock different rows. The
// second waits here, until the first transaction has ended.
async function lockFreeVideo(sql: SqlRunner, accountId: string): Promise<void> {
  await sql.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`free video of ${accountId.toLowerCase()}`]);
}

export async function readFreeVideo(sql: SqlRunner, accountId: string): Promise<'available' | 'reserved' | 'completed'> {
  const [row] = await sql.query<{ state: 'reserved' | 'completed' }>(
    "SELECT state FROM video_funding WHERE account_id = $1 AND source = 'free' AND state <> 'released'",
    [accountId],
  );
  return row?.state ?? 'available';
}

async function readNewestFunding(sql: SqlRunner, workspaceId: string, projectId: string): Promise<FundingRow | null> {
  const [row] = await sql.query<FundingRow>(
    'SELECT source, generation, state FROM video_funding WHERE workspace_id = $1 AND project_id = $2 ORDER BY generation DESC LIMIT 1',
    [workspaceId, projectId],
  );
  return row ?? null;
}

async function insertFunding(
  sql: SqlRunner, request: FundingRequest, chosen: { source: 'free' | 'plan'; planKey: string | null; generation: number },
): Promise<void> {
  const { principal, projectId, policy, now } = request;
  const accountId = chosen.source === 'free' ? principal.accountId : null;
  await sql.query(
    `INSERT INTO video_funding (workspace_id, project_id, generation, source, account_id, plan_key, policy_version, state, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'reserved', $8)`,
    [principal.workspaceId, projectId, chosen.generation, chosen.source, accountId, chosen.planKey, policy.version, now],
  );
}

function paymentProblem(): Refused {
  return refused('payment_problem', 'The last payment for this workspace did not go through. Update the payment details to make videos again. What you have is still here.');
}

function notRecognised(): Refused {
  return refused('plan_not_recognised', 'We cannot tell which plan this workspace pays for. This is our mistake. Please write to us. What you have is still here.');
}

export interface FundedVideo {
  workspaceId: string;
  projectId: string;
  generation: number;
  now: Date;
}

export type CompletionResult =
  | { status: 'completed'; isFirst: boolean }
  // The video was given up meanwhile. Whoever made this file must not hand it out.
  | { status: 'given_up' };

// Call this in the transaction that makes the first download or share link available. Later ones
// call it too, and change nothing.
export async function completeVideo(sql: SqlRunner, video: FundedVideo, completedBy: 'download' | 'share'): Promise<CompletionResult> {
  const row = await lockFunding(sql, video);
  if (row === null || row.state === 'released' || row.generation !== video.generation) {
    return { status: 'given_up' };
  }
  if (row.state === 'completed') {
    return { status: 'completed', isFirst: false };
  }
  await sql.query(
    `UPDATE video_funding SET state = 'completed', completed_by = $4, ended_at = $5
     WHERE workspace_id = $1 AND project_id = $2 AND generation = $3`,
    [video.workspaceId, video.projectId, video.generation, completedBy, video.now],
  );
  return { status: 'completed', isFirst: true };
}

// 'kept': the video is finished, so it stays counted. 'outdated': it was given up before, or
// begun again since.
export type ReleaseResult = 'released' | 'kept' | 'outdated';

// Call this in the transaction that gives a video up, after its work was cancelled there. The
// person can then use the free video, or the plan its place, for another one.
export async function releaseVideo(sql: SqlRunner, video: FundedVideo): Promise<ReleaseResult> {
  const row = await lockFunding(sql, video);
  if (row === null || row.state === 'released' || row.generation !== video.generation) {
    return 'outdated';
  }
  if (row.state === 'completed') {
    return 'kept';
  }
  await sql.query(
    "UPDATE video_funding SET state = 'released', ended_at = $4 WHERE workspace_id = $1 AND project_id = $2 AND generation = $3",
    [video.workspaceId, video.projectId, video.generation, video.now],
  );
  return 'released';
}

// Finishing and giving up lock the workspace's row first, as starting does. So they happen one
// after the other, and whichever is first decides. The rows are read by a second statement,
// because one that had waited for the lock would still see them as they were before.
async function lockFunding(sql: SqlRunner, { workspaceId, projectId }: FundedVideo): Promise<FundingRow | null> {
  await sql.query('SELECT workspace_id FROM billing_accounts WHERE workspace_id = $1 FOR UPDATE', [workspaceId]);
  return readNewestFunding(sql, workspaceId, projectId);
}
