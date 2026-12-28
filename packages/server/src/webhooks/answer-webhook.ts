// Answers one webhook over HTTP: check who sent it, store it, say yes. Nothing else happens here,
// because a provider waits only a few seconds and then sends the event again.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Database } from '../db/database.ts';
import { storeReceipt } from './receipts.ts';
import type { VerifiedEvent, WebhookDelivery, WebhookSource } from './webhook-types.ts';

// Far more than Resend or Stripe send.
const MAX_BODY_BYTES = 1_000_000;
// As in the table webhook_receipts.
const LONGEST_EVENT_ID = 255;

export interface AnswerWebhookOptions {
  database: Database;
  source: WebhookSource;
  now(): Date;
  log(line: string): void;
}

export async function answerWebhook(options: AnswerWebhookOptions, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const { database, source, now, log } = options;
  if (request.method !== 'POST') {
    return answer(response.setHeader('allow', 'POST'), 405);
  }
  const body = await readBody(request);
  if (body === 'broken_off') {
    response.destroy();
    return;
  }
  if (body === 'too_large') {
    // The rest is not read: this may be anybody.
    return answer(response.setHeader('connection', 'close'), 413);
  }
  const event = verifySafely(source, { body, headers: request.headers, now: now() });
  if (event === null) {
    log(`A ${source.provider} webhook was refused: its signature is wrong or too old.`);
    return answer(response, 400);
  }
  if (!canBeStored(event, body)) {
    // Refusing it would only make the provider send it for days.
    log(`A genuine ${source.provider} webhook was dropped: the database cannot hold it.`);
    return answer(response, 200);
  }
  try {
    await storeReceipt(database, source, event, body.toString('utf8'));
  } catch (error) {
    // Any answer but 2xx makes the provider send the event again later.
    log(`A ${source.provider} webhook could not be stored (${error instanceof Error ? error.name : typeof error}).`);
    return answer(response, 503);
  }
  answer(response, 200);
}

// Anybody can send anything here. What breaks the check is not genuine, and must not end the program.
function verifySafely(source: WebhookSource, delivery: WebhookDelivery): VerifiedEvent | null {
  try {
    return source.verify(delivery);
  } catch {
    return null;
  }
}

// Null characters and very long ids. No provider sends them.
function canBeStored({ eventId, eventType }: VerifiedEvent, body: Buffer): boolean {
  const hasRoom = eventId.length >= 1 && eventId.length <= LONGEST_EVENT_ID;
  return hasRoom && !eventId.includes('\0') && !eventType.includes('\0') && !body.includes(0);
}

function answer(response: ServerResponse, status: number): void {
  response.writeHead(status).end();
}

async function readBody(request: IncomingMessage): Promise<Buffer | 'too_large' | 'broken_off'> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    // Not destroyed on an early end: the refusal still has to go out on the same connection.
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY_BYTES) {
        return 'too_large';
      }
      chunks.push(chunk as Buffer);
    }
  } catch {
    return 'broken_off';
  }
  return Buffer.concat(chunks);
}
