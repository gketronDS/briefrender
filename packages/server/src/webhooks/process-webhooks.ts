// Handles stored events, one at a time. Any number of programs may do this at once; the database
// gives each event to one of them.
import type { Database } from '../db/database.ts';
import { claimReceipt, noteOutcome, putBackReceipt } from './receipts.ts';
import type { StoredWebhook, WebhookOutcome, WebhookSource } from './webhook-types.ts';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
// How long to wait after each failed try. After the last one a person has to look.
const WAITS_MS = [10 * SECOND, MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 4 * HOUR, 8 * HOUR];
const MOST_TRIES = WAITS_MS.length + 1;
const LEASE_MS = MINUTE;
// The handler is stopped well before another program may take the event.
const HANDLER_LIMIT_MS = 45 * SECOND;

export interface ProcessWebhooksOptions {
  database: Database;
  sources: readonly WebhookSource[];
  // Aborted to shut the program down.
  stop: AbortSignal;
  log(line: string): void;
  handlerLimitMs?: number;
}

// Gives false when there was nothing to do.
export async function processNextWebhook(options: ProcessWebhooksOptions): Promise<boolean> {
  const { database, sources, stop, log } = options;
  const receipt = await claimReceipt(database, sources, LEASE_MS);
  if (receipt === null) {
    return false;
  }
  const outcome = await tryToHandle(options, receipt);
  if (outcome.kind === 'try_again' && stop.aborted) {
    await putBackReceipt(database, receipt);
    return true;
  }
  const retryAfterMs = WAITS_MS[receipt.attempt - 1] ?? null;
  await noteOutcome(database, receipt, outcome, retryAfterMs);
  const reason = 'reason' in outcome ? `: ${outcome.reason}` : '';
  const giving = outcome.kind === 'try_again' && retryAfterMs === null ? '. That was the last try; a person has to look' : '';
  log(`Webhook ${receipt.id} (${receipt.provider} ${receipt.eventType}), try ${receipt.attempt}: ${outcome.kind}${reason}${giving}.`);
  return true;
}

async function tryToHandle({ sources, stop, handlerLimitMs = HANDLER_LIMIT_MS }: ProcessWebhooksOptions, receipt: StoredWebhook): Promise<WebhookOutcome> {
  // Only a program that dies in the middle leaves a try without an outcome.
  if (receipt.attempt > MOST_TRIES) {
    return { kind: 'needs_attention', reason: 'the program ended during the last tries' };
  }
  const source = sources.find((one) => one.provider === receipt.provider && one.environment === receipt.environment && one.instance === receipt.instance);
  if (source === undefined) {
    throw new Error('An event of an unknown source was taken.');
  }
  const signal = AbortSignal.any([stop, AbortSignal.timeout(handlerLimitMs)]);
  const tookTooLong = new Promise<WebhookOutcome>((resolve) => {
    const giveUp = (): void => resolve({ kind: 'try_again', reason: 'it took too long' });
    signal.addEventListener('abort', giveUp);
    if (signal.aborted) {
      giveUp(); // It was aborted before anybody listened.
    }
  });
  // A handler that does not listen to its signal must not keep all other events waiting. If it still
  // comes to an end later, markProcessed decides whether its change counts.
  return Promise.race([handle(source, receipt, signal), tookTooLong]);
}

async function handle(source: WebhookSource, receipt: StoredWebhook, signal: AbortSignal): Promise<WebhookOutcome> {
  try {
    return await source.handle(receipt, { signal });
  } catch (error) {
    // Only the kind of error: its message may repeat what is in the event.
    return { kind: 'try_again', reason: `unexpected ${error instanceof Error ? error.name : typeof error}` };
  }
}
