import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import type { OutgoingEmail } from './email-types.ts';
import { resendSender } from './resend-sender.ts';

const KEY = 'test-key-not-real';
const MAIL: OutgoingEmail = {
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'video-ready',
  from: 'Briefrender <hello@example.com>',
  to: 'ada@example.com',
  subject: 'Ready',
  text: 'It is ready.',
  html: '<p>It is ready.</p>',
};
const never = new AbortController().signal;

let baseUrl: string;
let reply: (request: IncomingMessage, response: ServerResponse) => void;
let seen: { path: string | undefined; headers: IncomingMessage['headers']; body: unknown }[];
const server = createServer(async (request, response) => {
  let text = '';
  for await (const chunk of request) text += chunk;
  seen.push({ path: request.url, headers: request.headers, body: JSON.parse(text) });
  reply(request, response);
});
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());
beforeEach(() => {
  seen = [];
});

function answerWith(status: number, body: unknown, headers: Record<string, string> = {}): void {
  reply = (_request, response) => response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
}
const send = () => resendSender({ apiKey: KEY, baseUrl }).send(MAIL, never);

test('sends the mail with a key that makes a repeat harmless, and our id as a tag', async () => {
  answerWith(200, { id: 'resend-1' });
  assert.deepEqual(await send(), { kind: 'accepted', providerMessageId: 'resend-1' });
  const [{ path, headers, body }] = seen;
  assert.equal(path, '/emails');
  assert.equal(headers.authorization, `Bearer ${KEY}`);
  assert.equal(headers['idempotency-key'], MAIL.id);
  assert.deepEqual(body, {
    from: MAIL.from, to: [MAIL.to], subject: 'Ready', text: 'It is ready.', html: '<p>It is ready.</p>',
    tags: [{ name: 'briefrender_email', value: MAIL.id }],
  });
});

test('what may pass by itself, or be put right in the settings, is tried again', async () => {
  const cases: [number, string, boolean][] = [
    [500, 'application_error', true], [503, 'service_unavailable', true], [409, 'concurrent_idempotent_requests', true],
    [429, 'rate_limit_exceeded', false], [429, 'daily_quota_exceeded', false], [401, 'missing_api_key', false], [403, 'validation_error', false],
    [422, 'invalid_from_address', false],
  ];
  for (const [status, name, mayBeTaken] of cases) {
    answerWith(status, { name, message: 'about ada@example.com' });
    assert.deepEqual(await send(), { kind: 'try_again', reason: `Resend answered ${status} ${name}`, mayBeTaken, afterMs: null });
  }
});

test('a wrong key is a mistake in the settings, also when Resend calls it a bad request', async () => {
  answerWith(400, { name: 'validation_error', message: 'API key is invalid' });
  assert.deepEqual(await send(), { kind: 'try_again', reason: 'Resend answered 400 validation_error', mayBeTaken: false, afterMs: null });
});

test('waits as long as Resend asks', async () => {
  answerWith(429, { name: 'rate_limit_exceeded' }, { 'retry-after': '7' });
  assert.deepEqual(await send(), { kind: 'try_again', reason: 'Resend answered 429 rate_limit_exceeded', mayBeTaken: false, afterMs: 7_000 });
});

test('a mail that will never be accepted is refused, without repeating its content', async () => {
  for (const [status, name] of [[422, 'validation_error'], [400, 'validation_error'], [409, 'invalid_idempotent_request']] as const) {
    answerWith(status, { name, message: 'about ada@example.com' });
    assert.deepEqual(await send(), { kind: 'refused', reason: `Resend answered ${status} ${name}` });
  }
});

test('an answer that is not understood is tried again: the key keeps it from arriving twice', async () => {
  reply = (_request, response) => response.writeHead(200).end('<html>');
  assert.equal((await send()).kind, 'try_again');
  answerWith(502, 'x');
  assert.deepEqual(await send(), { kind: 'try_again', reason: 'Resend answered 502', mayBeTaken: true, afterMs: null });
});

test('no answer at all is tried again', async () => {
  reply = (request) => request.socket.destroy();
  assert.deepEqual(await send(), { kind: 'try_again', reason: 'Resend did not answer', mayBeTaken: true, afterMs: null });
});

test('a redirect is not followed, so the key goes nowhere else', async () => {
  reply = (_request, response) => response.writeHead(307, { location: `${baseUrl}/elsewhere` }).end();
  assert.equal((await send()).kind, 'try_again');
  assert.equal(seen.length, 1);
});
