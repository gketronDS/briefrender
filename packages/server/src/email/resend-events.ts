// What Resend reports about mails that it took: delivered, bounced, called spam. The reports come in
// any order and more than once (https://resend.com/docs/webhooks/event-types).
import { z } from 'zod';
import type { Database, SqlRunner } from '../db/database.ts';
import { markProcessed } from '../webhooks/receipts.ts';
import type { WebhookHandler, WebhookOutcome } from '../webhooks/webhook-types.ts';
import { EMAIL_ID_TAG } from './resend-sender.ts';

type Delivery = 'delayed' | 'delivered' | 'failed' | 'bounced' | 'complained';
type BlockReason = 'bounced' | 'complained' | 'suppressed' | 'removed';

// From the weakest news to the strongest: later news of a weaker kind changes nothing.
const DELIVERY_ORDER: Delivery[] = ['delayed', 'delivered', 'failed', 'bounced', 'complained'];

// Null: Resend took the mail, and nothing more is known.
const DELIVERY_OF_EVENT: Record<string, Delivery | null> = {
  'email.sent': null,
  'email.delivery_delayed': 'delayed',
  'email.delivered': 'delivered',
  'email.failed': 'failed',
  'email.suppressed': 'failed',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
};

const emailEventSchema = z.object({
  type: z.string(),
  created_at: z.iso.datetime({ offset: true }),
  data: z.object({
    email_id: z.string(),
    bounce: z.object({ type: z.string() }).optional(),
  }),
});
type EmailEvent = z.infer<typeof emailEventSchema>;

const removalSchema = z.object({
  created_at: z.iso.datetime({ offset: true }),
  data: z.object({ email: z.string() }),
});

const UNKNOWN_FORM: WebhookOutcome = { kind: 'needs_attention', reason: 'the report does not have the form that Resend describes' };

export function resendEventHandler(database: Database): WebhookHandler {
  return async (receipt) => {
    const body: unknown = JSON.parse(receipt.body);
    if (receipt.eventType === 'suppression.removed') {
      const removal = removalSchema.safeParse(body);
      return removal.success ? allowAgain(database, receipt.id, removal.data) : UNKNOWN_FORM;
    }
    if (!Object.hasOwn(DELIVERY_OF_EVENT, receipt.eventType)) {
      return { kind: 'ignored' };
    }
    // The same Resend account may send mail for other products. Theirs do not have our tag.
    const emailId = findOurId(body);
    if (emailId === null) {
      return { kind: 'ignored' };
    }
    const event = emailEventSchema.safeParse(body);
    return event.success ? noteReport(database, receipt.id, emailId, event.data) : UNKNOWN_FORM;
  };
}

// We send tags as a list, and the reports have them as { name: value }. Both are understood.
const tagsSchema = z.object({
  data: z.object({
    tags: z.union([
      z.array(z.object({ name: z.string(), value: z.string() })).transform((tags) => Object.fromEntries(tags.map(({ name, value }) => [name, value]))),
      z.record(z.string(), z.string()),
    ]),
  }),
});

function findOurId(body: unknown): string | null {
  const read = tagsSchema.safeParse(body);
  const id = z.uuid().safeParse(read.data?.data.tags[EMAIL_ID_TAG]);
  return id.data ?? null;
}

async function noteReport(database: Database, receiptId: string, emailId: string, event: EmailEvent): Promise<WebhookOutcome> {
  return database.write(async (sql) => {
    const [email] = await sql.query<{ to: string | null }>('SELECT to_address AS "to" FROM emails WHERE id = $1 FOR UPDATE', [emailId]);
    if (email === undefined) {
      return { kind: 'ignored' };
    }
    if (await markProcessed(sql, receiptId)) {
      await updateEmail(sql, emailId, event);
      const reason = blockReasonOf(event);
      if (reason !== null && email.to !== null) {
        await noteAddress(sql, email.to, reason, event.created_at);
      }
    }
    return { kind: 'processed' };
  });
}

// Any report proves that Resend took the mail, also when we never got its answer, or when a repeat
// was refused or called off.
async function updateEmail(sql: SqlRunner, emailId: string, event: EmailEvent): Promise<void> {
  await sql.query(
    `UPDATE emails SET state = 'sent', problem = NULL, subject = NULL, text_body = NULL, html_body = NULL,
       provider_message_id = $2, settled_at = coalesce(settled_at, clock_timestamp())
     WHERE id = $1 AND state <> 'sent'`,
    [emailId, event.data.email_id],
  );
  await sql.query(
    `UPDATE emails SET delivery = $2
     WHERE id = $1 AND $2::text IS NOT NULL
       AND (delivery IS NULL OR array_position($3::text[], delivery) < array_position($3::text[], $2::text))`,
    [emailId, DELIVERY_OF_EVENT[event.type], DELIVERY_ORDER],
  );
}

// Null when the address may be written to again.
function blockReasonOf(event: EmailEvent): BlockReason | null {
  switch (event.type) {
    case 'email.bounced':
      return event.data.bounce?.type === 'Permanent' ? 'bounced' : null;
    case 'email.complained':
      return 'complained';
    case 'email.suppressed':
      return 'suppressed';
    default:
      return null;
  }
}

// Somebody took the address off Resend's own list, so ours follows. The list is for everything that
// uses the same Resend account, so an address that we never wrote to is not kept.
async function allowAgain(database: Database, receiptId: string, removal: z.infer<typeof removalSchema>): Promise<WebhookOutcome> {
  return database.write(async (sql) => {
    const known = await sql.query('SELECT 1 FROM emails WHERE lower(to_address) = lower($1) LIMIT 1', [removal.data.email]);
    const blocked = await sql.query('SELECT 1 FROM blocked_addresses WHERE address = lower($1)', [removal.data.email]);
    if ((await markProcessed(sql, receiptId)) && known.length + blocked.length > 0) {
      await noteAddress(sql, removal.data.email, 'removed', removal.created_at);
    }
    return { kind: 'processed' };
  });
}

async function noteAddress(sql: SqlRunner, address: string, reason: BlockReason, changedAt: string): Promise<void> {
  await sql.query(
    `INSERT INTO blocked_addresses AS known (address, is_blocked, reason, changed_at) VALUES (lower($1), $2, $3, $4)
     ON CONFLICT (address) DO UPDATE SET is_blocked = excluded.is_blocked, reason = excluded.reason, changed_at = excluded.changed_at
     WHERE excluded.changed_at > known.changed_at`,
    [address, reason !== 'removed', reason, changedAt],
  );
}
