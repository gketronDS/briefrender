// Handles stored events, one at a time. Any number of programs may do this at once; the database
// gives each event to one of them.
import type { Database } from '../db/database.ts';
import { claimReceipt, noteOutcome } from './receipts.ts';
import type { StoredWebhook, WebhookOutcome, WebhookSource } from './webhook-types.ts';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
// How long to wait after each failed try. After the last one a person has to look.
const WAITS_MS = [10 * SECOND, MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 4 * HOUR, 8 * HOUR];
const LEASE_MS = MINUTE;
// The handler is told to stop well before another program may take the event.
const HANDLER_LIMIT_MS = 45 * SECOND;

export interface ProcessWebhooksOptions {
  database: Database;
  sources: readonly WebhookSource[];
  // Aborted to shut the program down.
  stop: AbortSignal;
  log(line: string): void;
}

// Gives false when there was nothing to do.
export async function processNextWebhook(options: ProcessWebhooksOptions): Promise<boolean> {
  for (const source of options.sources) {
    const receipt = await claimReceipt(options.database, source, LEASE_MS);
    if (receipt !== null) {
      await processReceipt(options, source, receipt);
      return true;
    }
  }
  return false;
}

async function processReceipt({ database, stop, log }: ProcessWebhooksOptions, source: WebhookSource, receipt: StoredWebhook): Promise<void> {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(HANDLER_LIMIT_MS)]);
  const outcome = await handle(source, receipt, signal);
  const retryAfterMs = WAITS_MS[receipt.attempt - 1] ?? null;
  await noteOutcome(database, receipt, outcome, retryAfterMs);
  const reason = 'reason' in outcome ? `: ${outcome.reason}` : '';
  log(`Webhook ${receipt.id} (${receipt.provider} ${receipt.eventType}), try ${receipt.attempt}: ${outcome.kind}${reason}.`);
}

async function handle(source: WebhookSource, receipt: StoredWebhook, signal: AbortSignal): Promise<WebhookOutcome> {
  try {
    return await source.handle(receipt, { signal });
  } catch (error) {
    // Only the kind of error: its message may repeat what is in the event.
    return { kind: 'try_again', reason: `unexpected ${error instanceof Error ? error.name : typeof error}` };
  }
}
