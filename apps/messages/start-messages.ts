// Receives webhooks, handles them, and sends the queued mails, until it is closed. Two of these may
// run side by side. They are apart from the web app, so that a slow video keeps no mail waiting.
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConnectionLostError, StatementRefusedError } from '../../packages/server/src/db/database.ts';
import type { Database } from '../../packages/server/src/db/database.ts';
import type { EmailSender } from '../../packages/server/src/email/email-types.ts';
import { forgetOldEmails } from '../../packages/server/src/email/queue-email.ts';
import { sendNextEmail } from '../../packages/server/src/email/send-emails.ts';
import { answerWebhook } from '../../packages/server/src/webhooks/answer-webhook.ts';
import { processNextWebhook } from '../../packages/server/src/webhooks/process-webhooks.ts';
import { forgetOldWebhookBodies } from '../../packages/server/src/webhooks/receipts.ts';
import type { WebhookSource } from '../../packages/server/src/webhooks/webhook-types.ts';

const POLL_MS = 1_000;
const CLEAN_UP_EVERY_MS = 60 * 60 * 1_000;
// Anybody can connect here, so a sender that is slow on purpose is cut off.
const REQUEST_LIMIT_MS = 10_000;
const CHECK_LIMIT_EVERY_MS = 2_000;
const CLOSE_WITHIN_MS = 5_000;

export interface MessagesOptions {
  database: Database;
  sender: EmailSender;
  from: string;
  // Each one is heard at /webhooks/<provider>.
  sources: readonly WebhookSource[];
  host: string;
  // 0 takes any free port.
  port: number;
  // Never gets an address or anything from a mail.
  log(line: string): void;
  pollMs?: number;
  closeWithinMs?: number;
}

export interface RunningMessages {
  address: string;
  // Answers the webhooks that are coming in. A mail or an event that is not finished by then waits
  // for the next start.
  close(): Promise<void>;
}

export async function startMessages(options: MessagesOptions): Promise<RunningMessages> {
  const { database, sender, from, sources, host, port, log, pollMs = POLL_MS, closeWithinMs = CLOSE_WITHIN_MS } = options;
  const limits = { requestTimeout: REQUEST_LIMIT_MS, headersTimeout: REQUEST_LIMIT_MS, connectionsCheckingInterval: CHECK_LIMIT_EVERY_MS };
  const server = createServer(limits, (request, response) => {
    void answer(options, request, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const stopping = new AbortController();
  const stop = stopping.signal;
  const cleanUp = async (): Promise<boolean> => {
    await forgetOldWebhookBodies(database);
    await forgetOldEmails(database);
    return false;
  };
  const loops = [
    repeat(() => processNextWebhook({ database, sources, stop, log }), pollMs, stop, log),
    repeat(() => sendNextEmail({ database, sender, from, stop, log }), pollMs, stop, log),
    repeat(cleanUp, CLEAN_UP_EVERY_MS, stop, log),
  ];
  return {
    address: `http://${host}:${(server.address() as AddressInfo).port}`,
    close: async () => {
      stopping.abort();
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeIdleConnections();
      // Node no longer ends slow requests once the server is closing, so a stranger who says nothing
      // could keep the program from ending.
      const cutOff = setTimeout(() => server.closeAllConnections(), closeWithinMs);
      await Promise.all([closed, ...loops]);
      clearTimeout(cutOff);
    },
  };
}

async function answer({ database, sources, log }: MessagesOptions, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const source = sources.find(({ provider }) => request.url === `/webhooks/${provider}`);
  if (source === undefined) {
    response.writeHead(404).end();
    return;
  }
  await answerWebhook({ database, source, now: () => new Date(), log }, request, response);
}

// Does `step` again and again, and waits only when it found nothing to do. A database that is away
// for a while ends nothing; a mistake in this program does.
async function repeat(step: () => Promise<boolean>, waitMs: number, stop: AbortSignal, log: (line: string) => void): Promise<void> {
  while (!stop.aborted) {
    let didSomething = false;
    try {
      didSomething = await step();
    } catch (error) {
      if (!(error instanceof ConnectionLostError || error instanceof StatementRefusedError)) {
        throw error;
      }
      log(`${error.message} Trying again.`);
    }
    if (!didSomething) {
      await sleep(waitMs, undefined, { signal: stop }).catch(() => {}); // Only `stop` can end it early.
    }
  }
}
