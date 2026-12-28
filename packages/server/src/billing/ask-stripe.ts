// Brings the copy of a workspace's subscriptions up to date. Stripe's messages can come twice,
// late, or in the wrong order, so none of them is believed for what it says: each is only a
// reason to ask Stripe how things are now.
import type { SqlRunner } from '../db/database.ts';
import { isStillRunning } from './entitlement.ts';
import { planKeyOfPrice } from './billing-services.ts';
import type { BillingServices } from './billing-services.ts';
import type { PaidSubscription } from './payment-service.ts';

export type AskResult =
  | 'updated'
  // Somebody asked after us and was answered before us, so our answer was thrown away.
  | 'overtaken'
  // This workspace never began to pay.
  | 'no_customer'
  // Its customer belongs to Stripe's other side, test or live.
  | 'wrong_mode';

interface Question {
  customerId: string;
  number: number;
}

// More to write in the same transaction. When it throws, the change is undone too.
export type AlsoWrite = (sql: SqlRunner) => Promise<void>;

// May throw a PaymentServiceError; nothing has changed then, and what was known still holds.
// `alsoWrite` runs in the same transaction as the change, also when the answer was overtaken.
// It does not run when nothing was asked: for 'no_customer' and 'wrong_mode'.
export async function askStripe(services: BillingServices, workspaceId: string, alsoWrite: AlsoWrite = async () => {}): Promise<AskResult> {
  const question = await services.database.write((sql) => noteQuestion(sql, services, workspaceId));
  if (typeof question === 'string') {
    return question;
  }
  // No transaction is open here: Stripe may take long, and nobody should wait for a lock meanwhile.
  const subscriptions = await services.payments.listSubscriptions(question.customerId);
  const result = await services.database.write(async (sql) => {
    const kept = await keepAnswer(sql, services, workspaceId, question, subscriptions);
    await alsoWrite(sql);
    return kept;
  });
  const isUnknown = ({ status, priceId }: PaidSubscription): boolean => isStillRunning(status) && planKeyOfPrice(services.planPrices, priceId) === null;
  if (subscriptions.some(isUnknown)) {
    services.reportProblem('A customer pays for a price that belongs to no plan, so it allows nothing. Look at the price settings.');
  }
  return result;
}

async function noteQuestion(sql: SqlRunner, services: BillingServices, workspaceId: string): Promise<Question | 'no_customer' | 'wrong_mode'> {
  const [row] = await sql.query<{ stripe_mode: string; stripe_customer_id: string | null; last_question: number }>(
    'SELECT stripe_mode, stripe_customer_id, last_question FROM billing_accounts WHERE workspace_id = $1 FOR UPDATE',
    [workspaceId],
  );
  if (row === undefined || row.stripe_customer_id === null) {
    return 'no_customer';
  }
  if (row.stripe_mode !== services.payments.mode) {
    return 'wrong_mode';
  }
  const number = row.last_question + 1;
  await sql.query('UPDATE billing_accounts SET last_question = $2, asked_at = $3 WHERE workspace_id = $1', [workspaceId, number, services.clock.now()]);
  return { customerId: row.stripe_customer_id, number };
}

async function keepAnswer(
  sql: SqlRunner, services: BillingServices, workspaceId: string, question: Question, subscriptions: readonly PaidSubscription[],
): Promise<'updated' | 'overtaken'> {
  const [row] = await sql.query<{ last_answer: number }>('SELECT last_answer FROM billing_accounts WHERE workspace_id = $1 FOR UPDATE', [workspaceId]);
  if (row.last_answer > question.number) {
    return 'overtaken';
  }
  const late = await sql.query<{ stripe_subscription_id: string; past_due_since: Date }>(
    'SELECT stripe_subscription_id, past_due_since FROM subscriptions WHERE workspace_id = $1 AND past_due_since IS NOT NULL', [workspaceId],
  );
  const lateSince = new Map(late.map((known) => [known.stripe_subscription_id, known.past_due_since]));
  // The answer holds all of them, so whatever it does not name is gone.
  await sql.query('DELETE FROM subscriptions WHERE workspace_id = $1', [workspaceId]);
  for (const subscription of subscriptions) {
    await sql.query(
      `INSERT INTO subscriptions (workspace_id, stripe_subscription_id, status, plan_key, period_start, period_end, ends_at, past_due_since)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        workspaceId, subscription.id, subscription.status, planKeyOfPrice(services.planPrices, subscription.priceId),
        subscription.periodStart, subscription.periodEnd, subscription.endsAt,
        subscription.status === 'past_due' ? (lateSince.get(subscription.id) ?? services.clock.now()) : null,
      ],
    );
  }
  if (subscriptions.some(({ status }) => isStillRunning(status))) {
    await sql.query("UPDATE checkouts SET state = 'closed' WHERE workspace_id = $1 AND state = 'open'", [workspaceId]);
  }
  await sql.query('UPDATE billing_accounts SET last_answer = $2, answered_at = $3 WHERE workspace_id = $1', [workspaceId, question.number, services.clock.now()]);
  return 'updated';
}

export interface RepairReport {
  updated: number;
  failed: number;
}

// For a schedule: asks again about workspaces that nobody has asked about for a while, in case
// a message of Stripe's never arrived. The ones that waited longest come first.
export async function askAgainWhereDue(services: BillingServices, { olderThanMs, atMost }: { olderThanMs: number; atMost: number }): Promise<RepairReport> {
  const before = new Date(services.clock.now().getTime() - olderThanMs);
  const due = await services.database.readSnapshot((sql) => sql.query<{ workspace_id: string }>(
    `SELECT workspace_id FROM billing_accounts
     WHERE stripe_customer_id IS NOT NULL AND stripe_mode = $1 AND (asked_at IS NULL OR asked_at < $2)
     ORDER BY asked_at NULLS FIRST LIMIT $3`,
    [services.payments.mode, before, atMost],
  ));
  const report: RepairReport = { updated: 0, failed: 0 };
  for (const { workspace_id: workspaceId } of due) {
    try {
      await askStripe(services, workspaceId);
      report.updated += 1;
    } catch (error) {
      // Asked when it is due again. One workspace that fails must not keep the others from theirs.
      report.failed += 1;
      services.reportProblem(error instanceof Error ? error.message : 'Asking Stripe failed.');
    }
  }
  return report;
}
