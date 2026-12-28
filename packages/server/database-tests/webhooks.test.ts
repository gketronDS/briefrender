import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { ConnectionLostError } from '../src/db/database.ts';
import type { Database } from '../src/db/database.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';
import { answerWebhook } from '../src/webhooks/answer-webhook.ts';
import { processNextWebhook } from '../src/webhooks/process-webhooks.ts';
import { forgetOldWebhookBodies, listOpenReceipts, markProcessed, retryReceipt } from '../src/webhooks/receipts.ts';
import type { StoredWebhook, WebhookOutcome, WebhookSource } from '../src/webhooks/webhook-types.ts';

let testDatabase: TestDatabase;
let database: Database;
let server: Server;
let address: string;
let answersFrom: Database;
let handled: StoredWebhook[];
let outcome: () => Promise<WebhookOutcome>;

// Stands in for a provider: its signature is the word "genuine".
const source: WebhookSource = {
  provider: 'example',
  environment: 'test',
  instance: 'default',
  verify: ({ body, headers }) => (headers['x-signature'] === 'genuine' ? { eventId: String(headers['x-event']), eventType: JSON.parse(body.toString()).type } : null),
  handle: async (receipt) => {
    handled.push(receipt);
    return outcome();
  },
};
const quiet = (): void => {};
const processNext = (): Promise<boolean> => processNextWebhook({ database, sources: [source], stop: new AbortController().signal, log: quiet });

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  database = testDatabase.database;
  server = createServer((request, response) => void answerWebhook({ database: answersFrom, source, now: () => new Date(), log: quiet }, request, response));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
after(async () => {
  server.close();
  await testDatabase.drop();
});
beforeEach(async () => {
  answersFrom = database;
  handled = [];
  outcome = async () => ({ kind: 'processed' });
  await run('DELETE FROM webhook_receipts');
});

function run(statement: string, values: unknown[] = []): Promise<Record<string, unknown>[]> {
  return database.write((sql) => sql.query(statement, values));
}
async function deliver(eventId: string, body = '{"type":"thing.done"}', signature = 'genuine'): Promise<number> {
  const response = await fetch(address, { method: 'POST', body, headers: { 'x-signature': signature, 'x-event': eventId } });
  return response.status;
}
async function stateOf(eventId: string): Promise<unknown> {
  return (await run('SELECT state FROM webhook_receipts WHERE event_id = $1', [eventId]))[0]?.state;
}
const makeDue = (): Promise<unknown> => run('UPDATE webhook_receipts SET next_attempt_at = now()');

test('a genuine event is stored as it came, answered, and handled later', async () => {
  const body = '{ "type":"thing.done",  "name":"Zoë" }';
  assert.equal(await deliver('evt-1', body), 200);
  assert.equal(handled.length, 0);
  assert.equal(await processNext(), true);
  assert.equal(handled[0].body, body);
  assert.deepEqual([handled[0].eventId, handled[0].eventType, handled[0].attempt], ['evt-1', 'thing.done', 1]);
  assert.equal(await stateOf('evt-1'), 'processed');
  assert.equal(await processNext(), false);
});

test('an event with a wrong signature leaves nothing behind', async () => {
  assert.equal(await deliver('evt-1', undefined, 'forged'), 400);
  assert.equal((await run('SELECT 1 FROM webhook_receipts')).length, 0);
});

test('a signature check that breaks refuses the event and leaves the server running', async () => {
  assert.equal(await deliver('evt-1', 'not json'), 400);
  assert.equal(await deliver('evt-1'), 200);
});

test('a genuine event that could never be stored is dropped, and not sent for days', async () => {
  assert.equal(await deliver('x'.repeat(256)), 200);
  assert.equal(await deliver('evt-1', '{"type":"a\\u0000b"}'), 200);
  assert.equal((await run('SELECT 1 FROM webhook_receipts')).length, 0);
});

test('anything but POST and any body over the limit is refused', async () => {
  assert.equal((await fetch(address)).status, 405);
  assert.equal(await deliver('evt-1', JSON.stringify({ type: 'x'.repeat(1_100_000) })), 413);
  assert.equal((await run('SELECT 1 FROM webhook_receipts')).length, 0);
});

test('the same event twice is one receipt, also when both arrive together', async () => {
  assert.deepEqual(await Promise.all([deliver('evt-1'), deliver('evt-1'), deliver('evt-1')]), [200, 200, 200]);
  await processNext();
  assert.equal(await deliver('evt-1', '{"type":"thing.done","again":true}'), 200);
  assert.equal(await processNext(), false);
  assert.equal(handled.length, 1);
});

test('the same id from another provider, account or environment is another event', async () => {
  await deliver('evt-1');
  await run(`INSERT INTO webhook_receipts (id, provider, environment, instance, event_id, event_type, body, state, next_attempt_at, received_at)
    VALUES (gen_random_uuid(), 'example', 'live', 'default', 'evt-1', 'thing.done', '{}', 'received', now(), now())`);
  assert.equal(await processNext(), true);
  assert.equal(await processNext(), false); // The live one is not this program's.
});

test('when the database is away the provider is asked to send it again', async () => {
  const lose = async (): Promise<never> => { throw new ConnectionLostError('gone', false); };
  answersFrom = { ...database, write: lose };
  assert.equal(await deliver('evt-1'), 503);
});

test('an event that cannot be handled now waits, and is tried again', async () => {
  outcome = async () => ({ kind: 'try_again', reason: 'the service is busy' });
  await deliver('evt-1');
  await processNext();
  assert.equal(await stateOf('evt-1'), 'received');
  assert.equal(await processNext(), false);
  await makeDue();
  outcome = async () => ({ kind: 'processed' });
  await processNext();
  assert.equal(handled[1].attempt, 2);
  assert.equal(await stateOf('evt-1'), 'processed');
});

test('one that always fails ends with a person, and its message is not kept', async () => {
  outcome = async () => { throw new Error('customer Ada'); };
  await deliver('evt-1');
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    await makeDue();
    assert.equal(await processNext(), true);
  }
  const [open] = await listOpenReceipts(database, { provider: 'example' });
  assert.equal(open.state, 'needs_attention');
  assert.doesNotMatch(open.problem ?? '', /Ada/);
  await makeDue();
  assert.equal(await processNext(), false);
});

test('an event that ends the program each time is not tried for ever', async () => {
  await deliver('evt-1');
  await run('UPDATE webhook_receipts SET attempt = 10');
  assert.equal(await processNext(), true);
  assert.equal(handled.length, 0);
  assert.equal(await stateOf('evt-1'), 'needs_attention');
});

test('a handler that never ends keeps the others waiting only for its time', async () => {
  outcome = () => new Promise(() => {});
  await deliver('evt-1');
  await processNextWebhook({ database, sources: [source], stop: new AbortController().signal, log: quiet, handlerLimitMs: 30 });
  assert.equal(await stateOf('evt-1'), 'received');
  assert.equal((await listOpenReceipts(database))[0].problem, 'it took too long');
});

test('shutting down costs an event none of its tries', async () => {
  const stop = new AbortController();
  outcome = () => new Promise(() => stop.abort());
  await deliver('evt-1');
  await processNextWebhook({ database, sources: [source], stop: stop.signal, log: quiet });
  outcome = async () => ({ kind: 'processed' });
  assert.equal(await processNext(), true);
  assert.equal(handled[1].attempt, 1);
  outcome = () => new Promise(() => {});
  await deliver('evt-2');
  assert.equal(await processNextWebhook({ database, sources: [source], stop: AbortSignal.abort(), log: quiet }), true);
});

test('the event that waits longest comes first, whoever sent it', async () => {
  const other: WebhookSource = { ...source, provider: 'other' };
  await deliver('evt-1');
  await run(`INSERT INTO webhook_receipts (id, provider, environment, instance, event_id, event_type, body, state, next_attempt_at, received_at)
    VALUES (gen_random_uuid(), 'other', 'test', 'default', 'evt-2', 'thing.done', '{}', 'received', now() - interval '1 minute', now())`);
  await processNextWebhook({ database, sources: [source, other], stop: new AbortController().signal, log: quiet });
  assert.equal(handled[0].provider, 'other');
});

test('a person, or the provider sending it again, gives such an event new tries', async () => {
  outcome = async () => ({ kind: 'needs_attention', reason: 'no such customer' });
  await deliver('evt-1');
  await processNext();
  const [open] = await listOpenReceipts(database, { provider: 'example' });
  assert.equal(open.problem, 'no such customer');
  assert.equal(await retryReceipt(database, open.id), true);
  await processNext();
  assert.equal(await stateOf('evt-1'), 'needs_attention');
  outcome = async () => ({ kind: 'ignored' });
  await deliver('evt-1');
  await processNext();
  assert.equal(await stateOf('evt-1'), 'ignored');
  assert.equal(await retryReceipt(database, open.id), false);
});

test('markProcessed settles an event once, together with the change', async () => {
  await deliver('evt-1');
  outcome = async () => {
    const { id } = handled[0];
    await assert.rejects(database.write(async (sql) => {
      assert.equal(await markProcessed(sql, id), true);
      throw new Error('the change failed');
    }));
    assert.equal(await stateOf('evt-1'), 'received');
    assert.equal(await database.write((sql) => markProcessed(sql, id)), true);
    assert.equal(await database.write((sql) => markProcessed(sql, id)), false);
    return { kind: 'needs_attention', reason: 'too late to say so' };
  };
  await processNext();
  assert.equal(await stateOf('evt-1'), 'processed');
});

test('an event whose worker died is taken again after a while, and the first worker can no longer settle it', async () => {
  await deliver('evt-1');
  outcome = async () => {
    if (handled.length === 1) {
      await makeDue(); // As if the lease had run out.
      await processNext();
      return { kind: 'needs_attention', reason: 'from the first worker' };
    }
    return { kind: 'ignored' };
  };
  await processNext();
  assert.equal(handled.length, 2);
  assert.equal(await stateOf('evt-1'), 'ignored');
});

test('the content of settled events goes away, and a late repeat is still known', async () => {
  await deliver('evt-1');
  await processNext();
  await deliver('evt-2');
  await run("UPDATE webhook_receipts SET received_at = now() - interval '31 days', settled_at = settled_at - interval '31 days'");
  await forgetOldWebhookBodies(database);
  const rows = await run('SELECT event_id, body FROM webhook_receipts ORDER BY event_id');
  assert.deepEqual(rows, [{ event_id: 'evt-1', body: null }, { event_id: 'evt-2', body: '{"type":"thing.done"}' }]);
  assert.equal(await deliver('evt-1'), 200);
  await processNext();
  assert.deepEqual(handled.map((one) => one.eventId), ['evt-1', 'evt-2']);
});
