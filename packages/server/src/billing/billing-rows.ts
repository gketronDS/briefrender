// Reads and locks the rows that the steps of billing share.
import type { SqlRunner } from '../db/database.ts';
import type { BillingAccount } from './billing-services.ts';
import type { KnownSubscription } from './entitlement.ts';
import type { PaymentMode } from './payment-service.ts';

interface AccountRow {
  stripe_mode: PaymentMode | null;
  stripe_customer_id: string | null;
  answered_at: Date | null;
}

interface SubscriptionRow {
  status: string;
  plan_key: string | null;
  period_start: Date;
  period_end: Date;
  ends_at: Date | null;
  past_due_since: Date | null;
}

const ACCOUNT_COLUMNS = 'stripe_mode, stripe_customer_id, answered_at';

// Everything that counts videos or changes a plan begins here. The lock lasts until the
// transaction ends, so the next request sees what this one has done.
export async function lockBillingAccount(sql: SqlRunner, workspaceId: string, now: Date): Promise<BillingAccount> {
  await sql.query('INSERT INTO billing_accounts (workspace_id, created_at) VALUES ($1, $2) ON CONFLICT (workspace_id) DO NOTHING', [workspaceId, now]);
  const [row] = await sql.query<AccountRow>(`SELECT ${ACCOUNT_COLUMNS} FROM billing_accounts WHERE workspace_id = $1 FOR UPDATE`, [workspaceId]);
  return accountOf(row);
}

// Null when nothing about payments ever happened in this workspace.
export async function readBillingAccount(sql: SqlRunner, workspaceId: string): Promise<BillingAccount | null> {
  const [row] = await sql.query<AccountRow>(`SELECT ${ACCOUNT_COLUMNS} FROM billing_accounts WHERE workspace_id = $1`, [workspaceId]);
  return row === undefined ? null : accountOf(row);
}

function accountOf(row: AccountRow): BillingAccount {
  const { stripe_customer_id: id, stripe_mode: mode, answered_at: answeredAt } = row;
  return { customer: id === null || mode === null ? null : { id, mode }, answeredAt };
}

// Only those of the side in use. What was bought with a test card allows nothing on the live side.
export async function readSubscriptions(sql: SqlRunner, workspaceId: string, mode: PaymentMode): Promise<KnownSubscription[]> {
  const rows = await sql.query<SubscriptionRow>(
    `SELECT status, plan_key, period_start, period_end, ends_at, past_due_since
     FROM subscriptions JOIN billing_accounts USING (workspace_id) WHERE workspace_id = $1 AND stripe_mode = $2`,
    [workspaceId, mode],
  );
  return rows.map((row) => ({
    status: row.status, planKey: row.plan_key, periodStart: row.period_start, periodEnd: row.period_end, endsAt: row.ends_at,
    pastDueSince: row.past_due_since,
  }));
}

// Videos made on the plan since its paid period began. One that was given up does not count.
export async function countPlanVideos(sql: SqlRunner, workspaceId: string, since: Date): Promise<number> {
  const [{ count }] = await sql.query<{ count: number }>(
    `SELECT count(*)::integer AS count FROM video_funding
     WHERE workspace_id = $1 AND source = 'plan' AND state <> 'released' AND created_at >= $2`,
    [workspaceId, since],
  );
  return count;
}
