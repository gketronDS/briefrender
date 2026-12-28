// What every provider that sends us webhooks (Resend, Stripe) has to bring along.
import type { IncomingHttpHeaders } from 'node:http';

export interface WebhookDelivery {
  // The bytes as they came. The signature is over these, not over what they mean.
  body: Buffer;
  headers: IncomingHttpHeaders;
  now: Date;
}

export interface VerifiedEvent {
  // The same for every repeat of one event.
  eventId: string;
  eventType: string;
}

// Null when the signature is wrong or too old, or when the body is not JSON.
export type VerifyWebhook = (delivery: WebhookDelivery) => VerifiedEvent | null;

export type WebhookEnvironment = 'test' | 'live';

// These three come from our own settings, never from what was sent.
export interface WebhookOrigin {
  provider: string;
  environment: WebhookEnvironment;
  // Which account at the provider.
  instance: string;
}

export interface StoredWebhook extends WebhookOrigin {
  id: string;
  eventId: string;
  eventType: string;
  body: string;
  // 1 the first time.
  attempt: number;
  receivedAt: Date;
}

// A reason is stored and logged, so it never holds a customer's data.
export type WebhookOutcome =
  | { kind: 'processed' }
  | { kind: 'ignored' }
  | { kind: 'try_again'; reason: string }
  | { kind: 'needs_attention'; reason: string };

export interface WebhookTools {
  // Aborted when the program is shut down, or when another worker may soon take the event.
  signal: AbortSignal;
}

// Called after the provider got its answer, with no transaction open.
// - It may run more than once for one event, and twice at the same moment. To make a change exactly
//   once, call markProcessed inside the transaction that makes it.
// - Events come in any order. Where the order matters, ask the provider how things are now.
// - An error it throws counts as `try_again`, and so does taking longer than 45 seconds.
export type WebhookHandler = (receipt: StoredWebhook, tools: WebhookTools) => Promise<WebhookOutcome>;

export interface WebhookSource extends WebhookOrigin {
  verify: VerifyWebhook;
  handle: WebhookHandler;
}
