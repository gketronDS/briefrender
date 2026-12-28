// The events that were received, in the table webhook_receipts.
import { randomUUID } from 'node:crypto';
import type { Database, SqlRunner } from '../db/database.ts';
import { isUuid } from '../db/run-mutation.ts';
import type { StoredWebhook, VerifiedEvent, WebhookOrigin, WebhookOutcome } from './webhook-types.ts';

const DAYS_TO_KEEP_BODIES = 30;

// Returns only when the event is safely stored, or was stored before. A repeat keeps the first
// body: a provider may write the same event a little differently each time. When the event waits
// for a person, the repeat is that person pressing "send again" at the provider.
export async function storeReceipt(database: Database, origin: WebhookOrigin, event: VerifiedEvent, body: string): Promise<void> {
  const { provider, environment, instance } = origin;
  await database.write((sql) => sql.query(
    `INSERT INTO webhook_receipts (id, provider, environment, instance, event_id, event_type, body, state, next_attempt_at, received_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'received', clock_timestamp(), clock_timestamp())
     ON CONFLICT ON CONSTRAINT webhook_receipts_event_is_new
     DO UPDATE SET state = 'received', attempt = 0, problem = NULL, next_attempt_at = clock_timestamp()
     WHERE webhook_receipts.state = 'needs_attention'`,
    [randomUUID(), provider, environment, instance, event.eventId, event.eventType, body],
  ));
}

// Takes the event that waits longest, whoever sent it, and keeps others from it for `leaseMs`.
export async function claimReceipt(database: Database, origins: readonly WebhookOrigin[], leaseMs: number): Promise<StoredWebhook | null> {
  const [receipt] = await database.write((sql) => sql.query<StoredWebhook>(
    `UPDATE webhook_receipts
     SET attempt = attempt + 1, next_attempt_at = clock_timestamp() + $4 * interval '1 millisecond'
     WHERE id = (
       SELECT id FROM webhook_receipts
       WHERE (provider, environment, instance) IN (SELECT * FROM unnest($1::text[], $2::text[], $3::text[]))
         AND state = 'received' AND next_attempt_at <= clock_timestamp()
       ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING id, provider, environment, instance, event_id AS "eventId", event_type AS "eventType", body, attempt, received_at AS "receivedAt"`,
    [origins.map((one) => one.provider), origins.map((one) => one.environment), origins.map((one) => one.instance), leaseMs],
  ));
  return receipt ?? null;
}

// For a handler, inside the transaction that makes its change. False: somebody else has settled
// this event already. Then change nothing, and leave the transaction.
export async function markProcessed(sql: SqlRunner, receiptId: string): Promise<boolean> {
  const settled = await sql.query(
    `UPDATE webhook_receipts SET state = 'processed', problem = NULL, settled_at = clock_timestamp()
     WHERE id = $1 AND state = 'received' RETURNING id`,
    [receiptId],
  );
  return settled.length === 1;
}

// The program is being shut down, so the event waits for the next one. This try does not count.
export async function putBackReceipt(database: Database, receipt: StoredWebhook): Promise<void> {
  await database.write((sql) => sql.query(
    `UPDATE webhook_receipts SET attempt = attempt - 1, next_attempt_at = clock_timestamp()
     WHERE id = $1 AND state = 'received' AND attempt = $2`,
    [receipt.id, receipt.attempt],
  ));
}

// Notes what the handler said. Changes nothing when the handler has already called markProcessed,
// or when another worker has taken the event since. Without `retryAfterMs` there is no next try.
export async function noteOutcome(database: Database, receipt: StoredWebhook, outcome: WebhookOutcome, retryAfterMs: number | null): Promise<void> {
  const isSettled = outcome.kind === 'processed' || outcome.kind === 'ignored';
  const waits = outcome.kind === 'try_again' && retryAfterMs !== null;
  const state = isSettled ? outcome.kind : waits ? 'received' : 'needs_attention';
  await database.write((sql) => sql.query(
    `UPDATE webhook_receipts
     SET state = $3, problem = $4, next_attempt_at = clock_timestamp() + $5 * interval '1 millisecond',
       settled_at = CASE WHEN $6 THEN clock_timestamp() END
     WHERE id = $1 AND state = 'received' AND attempt = $2`,
    [receipt.id, receipt.attempt, state, 'reason' in outcome ? outcome.reason : null, retryAfterMs ?? 0, isSettled],
  ));
}

export interface OpenReceipt {
  id: string;
  provider: string;
  eventId: string;
  eventType: string;
  state: 'received' | 'needs_attention';
  problem: string | null;
  attempt: number;
  receivedAt: Date;
}

// What is not settled yet, the oldest first.
export function listOpenReceipts(database: Database, filter: { provider?: string; receivedBefore?: Date } = {}): Promise<OpenReceipt[]> {
  return database.readSnapshot((sql) => sql.query<OpenReceipt>(
    `SELECT id, provider, event_id AS "eventId", event_type AS "eventType", state, problem, attempt, received_at AS "receivedAt"
     FROM webhook_receipts
     WHERE settled_at IS NULL AND ($1::text IS NULL OR provider = $1) AND ($2::timestamptz IS NULL OR received_at < $2)
     ORDER BY received_at LIMIT 500`,
    [filter.provider ?? null, filter.receivedBefore ?? null],
  ));
}

// A person has looked at the event and wants it handled again. False when there is nothing to do.
export async function retryReceipt(database: Database, receiptId: string): Promise<boolean> {
  if (!isUuid(receiptId)) {
    return false;
  }
  const waiting = await database.write((sql) => sql.query(
    `UPDATE webhook_receipts SET state = 'received', attempt = 0, problem = NULL, next_attempt_at = clock_timestamp()
     WHERE id = $1 AND state = 'needs_attention' RETURNING id`,
    [receiptId],
  ));
  return waiting.length === 1;
}

// Empties settled events that are old. The row stays, so that a very late repeat is still known.
export async function forgetOldWebhookBodies(database: Database): Promise<void> {
  await database.write((sql) => sql.query(
    "UPDATE webhook_receipts SET body = NULL WHERE body IS NOT NULL AND settled_at < clock_timestamp() - $1 * interval '1 day'",
    [DAYS_TO_KEEP_BODIES],
  ));
}
