// Resend as a sender of webhooks. Another provider gets a file like this one and a line in main.ts.
import type { Database } from '../../packages/server/src/db/database.ts';
import { resendEventHandler } from '../../packages/server/src/email/resend-events.ts';
import { verifyStandardWebhook } from '../../packages/server/src/webhooks/standard-webhook.ts';
import type { WebhookEnvironment, WebhookSource } from '../../packages/server/src/webhooks/webhook-types.ts';

export function resendSource(database: Database, environment: WebhookEnvironment, secrets: readonly string[]): WebhookSource {
  return { provider: 'resend', environment, instance: 'default', verify: verifyStandardWebhook(secrets), handle: resendEventHandler(database) };
}
