// What a message from Stripe leads to. Receiving and storing it is shared with other services;
// this file checks that it is genuine, and then asks Stripe how things are now.
import type { IncomingHttpHeaders } from 'node:http';
import Stripe from 'stripe';
import { z } from 'zod';
import type { SqlRunner } from '../db/database.ts';
import { askStripe } from './ask-stripe.ts';
import type { BillingServices } from './billing-services.ts';

// A message with an older signature may be a copy that somebody sends again.
const OLDEST_SIGNATURE_SECONDS = 300;

const EventSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  livemode: z.boolean(),
  data: z.object({ object: z.object({ customer: z.union([z.string(), z.object({ id: z.string() })]).nullish() }) }),
});

export interface WebhookDelivery {
  // The bytes as they came. The signature is over them, not over what they mean.
  body: Buffer;
  headers: IncomingHttpHeaders;
  now: Date;
}

// Null means that it is not from Stripe, or not meant for this address.
export function verifyStripeWebhook({ body, headers, now }: WebhookDelivery, secrets: readonly string[]): { eventId: string; eventType: string } | null {
  const signature = headers['stripe-signature'];
  if (typeof signature !== 'string' || !secrets.some((secret) => isSignedWith(secret, body, signature, now))) {
    return null;
  }
  const event = parseEvent(body.toString('utf8'));
  return event === null ? null : { eventId: event.id, eventType: event.type };
}

function isSignedWith(secret: string, body: Buffer, signature: string, now: Date): boolean {
  try {
    // Not `constructEvent`: that also reads the body, and its error would repeat part of it.
    const { signature: checker } = Stripe.webhooks;
    return checker !== null && checker.verifyHeader(body, signature, secret, OLDEST_SIGNATURE_SECONDS, undefined, now.getTime());
  } catch (error) {
    if (error instanceof Stripe.errors.StripeSignatureVerificationError) {
      return false;
    }
    throw error;
  }
}

function parseEvent(body: string): z.infer<typeof EventSchema> | null {
  try {
    return EventSchema.safeParse(JSON.parse(body)).data ?? null;
  } catch {
    return null; // Not JSON.
  }
}

export type WebhookOutcome = { kind: 'processed' } | { kind: 'ignored' } | { kind: 'needs_attention'; reason: string };

// After any of these, a subscription may be another than before.
const CHANGES_A_SUBSCRIPTION = /^(customer\.subscription\.|checkout\.session\.|invoice\.(paid|payment_failed|payment_action_required)$)/;
// Throws a PaymentServiceError when Stripe does not answer: the message is then tried again later.
// `markProcessed` runs in the same transaction as the change, so that both are kept or neither.
// When nothing changes it does not run, and the receiver notes the outcome that is returned.
export async function applyStripeWebhook(services: BillingServices, body: string, markProcessed: (sql: SqlRunner) => Promise<void>): Promise<WebhookOutcome> {
  const event = parseEvent(body);
  if (event === null) {
    return { kind: 'needs_attention', reason: 'a stored message of Stripe cannot be read' };
  }
  const isOfThisMode = event.livemode === (services.payments.mode === 'live');
  if (!isOfThisMode) {
    return { kind: 'ignored' };
  }
  // It does not name its customer, so it cannot be told whether it is about Briefrender.
  if (event.type === 'charge.dispute.created') {
    return needsAPerson(event.type);
  }
  const { customer } = event.data.object;
  const customerId = typeof customer === 'string' ? customer : (customer?.id ?? null);
  if (customerId === null || !(CHANGES_A_SUBSCRIPTION.test(event.type) || event.type === 'charge.refunded')) {
    return { kind: 'ignored' };
  }
  const workspaceId = await findWorkspace(services, customerId);
  // The same Stripe account can sell other things, to customers that are not ours.
  if (workspaceId === null) {
    return { kind: 'ignored' };
  }
  if (event.type === 'charge.refunded') {
    return needsAPerson(event.type);
  }
  await askStripe(services, workspaceId, markProcessed);
  return { kind: 'processed' };
}

// Money went back, or a bank asks for it back. What that means for a plan is not decided, so
// somebody has to look. The plan stays as Stripe has it.
function needsAPerson(eventType: string): WebhookOutcome {
  return { kind: 'needs_attention', reason: `${eventType}: look at it in Stripe and decide about the plan` };
}

// The customer is noted before its first payment page opens, so one who can pay is always known.
async function findWorkspace(services: BillingServices, customerId: string): Promise<string | null> {
  const [row] = await services.database.readSnapshot((sql) => sql.query<{ workspace_id: string }>(
    'SELECT workspace_id FROM billing_accounts WHERE stripe_customer_id = $1 AND stripe_mode = $2',
    [customerId, services.payments.mode],
  ));
  return row?.workspace_id ?? null;
}
