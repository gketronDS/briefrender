// The whole way with a stand-in for Resend on this computer: a mail is queued, sent, reported on by
// webhook, and its status changes. No real mail is sent.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConnectionLostError } from '../../../packages/server/src/db/database.ts';
import type { Database } from '../../../packages/server/src/db/database.ts';
import { readEmailStatus } from '../../../packages/server/src/email/queue-email.ts';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import { createTestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import type { TestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import { signStandardWebhook } from '../../../packages/server/src/webhooks/standard-webhook.ts';
import { resendSender } from '../../../packages/server/src/email/resend-sender.ts';
import { resendSource } from '../resend-source.ts';
import { startMessages } from '../start-messages.ts';
import type { RunningMessages } from '../start-messages.ts';
import { queueTestEmail } from '../test-email.ts';

const SECRET = `whsec_${Buffer.from('not a real secret').toString('base64')}`;
const taken = new Map<string, string>(); // Resend's id by our key, as the real service keeps it.
let testDatabase: TestDatabase;
let running: RunningMessages;
let losesNextQuery = false;

const resend = createServer(async (request, response) => {
  for await (const _ of request);
  const key = String(request.headers['idempotency-key']);
  taken.set(key, taken.get(key) ?? `resend-${taken.size + 1}`);
  response.end(JSON.stringify({ id: taken.get(key) }));
});

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  await new Promise<void>((resolve) => resend.listen(0, '127.0.0.1', resolve));
  const { database } = testDatabase;
  const shaky: Database = {
    ...database,
    write: (work) => {
      if (losesNextQuery) {
        losesNextQuery = false;
        throw new ConnectionLostError('gone for a moment', false);
      }
      return database.write(work);
    },
  };
  running = await startMessages({
    database: shaky,
    sender: resendSender({ apiKey: 'test-key-not-real', baseUrl: `http://127.0.0.1:${(resend.address() as AddressInfo).port}` }),
    from: 'Briefrender <hello@example.com>',
    sources: [resendSource(database, 'test', [SECRET])],
    host: '127.0.0.1',
    port: 0,
    pollMs: 20,
    log: () => {},
  });
});
after(async () => {
  await running.close();
  resend.close();
  await testDatabase.drop();
});

async function waitFor(dedupeKey: string, delivery: string | null): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    const status = await testDatabase.database.readSnapshot((sql) => readEmailStatus(sql, LOCAL_PRINCIPAL.workspaceId, dedupeKey));
    if (status?.state === 'sent' && status.delivery === delivery) {
      return;
    }
    await sleep(25);
  }
  assert.fail(`The mail never became "sent, ${delivery}".`);
}

test('a mail goes out, and the report about it comes back', async () => {
  const queued = await queueTestEmail(testDatabase.database, 'ada@example.com');
  assert.ok(queued !== null);
  await waitFor(queued.dedupeKey, null);
  const providerId = taken.get(queued.emailId);
  const body = Buffer.from(JSON.stringify({
    type: 'email.delivered', created_at: '2026-12-28T10:00:00.000Z', data: { email_id: providerId, to: ['ada@example.com'], tags: { briefrender_email: queued.emailId } },
  }));
  const headers = signStandardWebhook(SECRET, 'msg_1', new Date(), body);
  for (let times = 0; times < 2; times += 1) {
    assert.equal((await fetch(`${running.address}/webhooks/resend`, { method: 'POST', body, headers })).status, 200);
  }
  await waitFor(queued.dedupeKey, 'delivered');
});

test('only the addresses of the sources exist, and only signed events count', async () => {
  assert.equal((await fetch(`${running.address}/`)).status, 404);
  assert.equal((await fetch(`${running.address}/webhooks/other`, { method: 'POST', body: '{}' })).status, 404);
  assert.equal((await fetch(`${running.address}/webhooks/resend`, { method: 'POST', body: '{}' })).status, 400);
});

test('goes on after the database was away for a moment', async () => {
  losesNextQuery = true;
  await sleep(60);
  assert.equal(losesNextQuery, false);
  const queued = await queueTestEmail(testDatabase.database, 'ada@example.com');
  assert.ok(queued !== null);
  await waitFor(queued.dedupeKey, null);
});

test('an address that is none is not queued', async () => {
  assert.equal(await queueTestEmail(testDatabase.database, 'ada'), null);
});

test('strangers who connect and say nothing cannot keep the program from ending', async () => {
  const { database } = testDatabase;
  const other = await startMessages({
    database, sender: resendSender({ apiKey: 'test-key-not-real' }), from: 'a@example.com', sources: [resendSource(database, 'test', [SECRET])],
    host: '127.0.0.1', port: 0, log: () => {}, closeWithinMs: 50,
  });
  const port = Number(new URL(other.address).port);
  const silent = connect(port, '127.0.0.1');
  const halfway = connect(port, '127.0.0.1', () => halfway.write('POST /webhooks/resend HTTP/1.1\r\nhost: a\r\ncontent-length: 9\r\n\r\nabc'));
  for (const socket of [silent, halfway]) socket.on('error', () => {});
  await sleep(50);
  const ended = await Promise.race([other.close().then(() => true), sleep(2_000, false)]);
  silent.destroy();
  halfway.destroy();
  assert.equal(ended, true);
});
