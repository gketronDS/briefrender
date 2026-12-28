// The signature of "Standard Webhooks" (standardwebhooks.com), which Resend and others use through
// a service called Svix: HMAC-SHA256 over "<id>.<time>.<body>".
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { VerifyWebhook } from './webhook-types.ts';

const SECRET_PREFIX = 'whsec_';
const VERSION_PREFIX = 'v1,';
// Providers use 24 bytes or more. A secret that was cut off while copying must not pass: a key of
// zero bytes would accept anybody's signature.
const SHORTEST_KEY_BYTES = 16;
// An old message that somebody caught and sends again is refused. The clocks may differ a little.
const TOLERANCE_SECONDS = 5 * 60;

// Several secrets, because during a change of the secret both the old and the new one are in use.
export function verifyStandardWebhook(secrets: readonly string[]): VerifyWebhook {
  if (secrets.length === 0) {
    throw new Error('A webhook secret is needed.');
  }
  const keys = secrets.map(readKey);
  return ({ body, headers, now }) => {
    const id = headerOf(headers, 'id');
    const timestamp = headerOf(headers, 'timestamp');
    const signatures = headerOf(headers, 'signature').split(' ').filter((one) => one.startsWith(VERSION_PREFIX));
    if (id === '' || !/^\d{1,12}$/.test(timestamp)) {
      return null;
    }
    if (Math.abs(now.getTime() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) {
      return null;
    }
    const isGenuine = keys.some((key) => {
      const expected = signatureOf(key, id, timestamp, body);
      return signatures.some((signature) => isSame(signature, expected));
    });
    const eventType = isGenuine ? readType(body) : null;
    return eventType === null ? null : { eventId: id, eventType };
  };
}

// What the provider does. Only tests, and tries on your own computer, need it.
export function signStandardWebhook(secret: string, id: string, at: Date, body: Buffer): Record<string, string> {
  const timestamp = String(Math.floor(at.getTime() / 1000));
  return { 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': signatureOf(readKey(secret), id, timestamp, body) };
}

function readKey(secret: string): Buffer {
  const encoded = secret.trim().replace(SECRET_PREFIX, '');
  // Checked here because Buffer.from skips over what is not base64.
  const isBase64 = /^[A-Za-z0-9+/]+={0,2}$/.test(encoded);
  const key = Buffer.from(encoded, 'base64');
  if (!isBase64 || key.length < SHORTEST_KEY_BYTES) {
    throw new Error(`A webhook secret must be ${SECRET_PREFIX} and then at least ${SHORTEST_KEY_BYTES} bytes as base64.`);
  }
  return key;
}

function signatureOf(key: Buffer, id: string, timestamp: string, body: Buffer): string {
  const hash = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(body);
  return `${VERSION_PREFIX}${hash.digest('base64')}`;
}

function headerOf(headers: IncomingHttpHeaders, name: string): string {
  const value = headers[`svix-${name}`] ?? headers[`webhook-${name}`];
  return typeof value === 'string' ? value : '';
}

// Takes equally long for every wrong signature, so that the time tells nobody how close they are.
function isSame(sent: string, expected: string): boolean {
  const sentBytes = Buffer.from(sent);
  const expectedBytes = Buffer.from(expected);
  return sentBytes.length === expectedBytes.length && timingSafeEqual(sentBytes, expectedBytes);
}

function readType(body: Buffer): string | null {
  try {
    const event: unknown = JSON.parse(body.toString('utf8'));
    const type = typeof event === 'object' && event !== null && 'type' in event ? event.type : undefined;
    return typeof type === 'string' ? type : 'unknown';
  } catch {
    return null;
  }
}
