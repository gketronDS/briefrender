import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { Database } from '../src/db/database.ts';
import type { EmailSender, OutgoingEmail, SendResult } from '../src/email/email-types.ts';
import { cancelEmail, forgetEmailsTo, forgetOldEmails, queueEmail, readEmailStatus } from '../src/email/queue-email.ts';
import type { EmailRequest } from '../src/email/queue-email.ts';
import { resendEventHandler } from '../src/email/resend-events.ts';
import { sendNextEmail } from '../src/email/send-emails.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';
import { claimReceipt, storeReceipt } from '../src/webhooks/receipts.ts';
import type { WebhookOutcome } from '../src/webhooks/webhook-types.ts';

const { workspaceId } = LOCAL_PRINCIPAL;
const ORIGIN = { provider: 'resend', environment: 'test', instance: 'default' } as const;
const CONTENT = { kind: 'video-ready', subject: 'Ready', text: 'secret link', html: '<p>secret link</p>' };

let testDatabase: TestDatabase;
let database: Database;
let sent: OutgoingEmail[];
let logged: string[];
let result: () => Promise<SendResult>;
const sender: EmailSender = {
  send: async (mail) => {
    sent.push(mail);
    return result();
  },
};

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  database = testDatabase.database;
});
after(() => testDatabase.drop());
beforeEach(async () => {
  sent = [];
  logged = [];
  result = async () => ({ kind: 'accepted', providerMessageId: 'provider-1' });
  await run('DELETE FROM emails');
  await run('DELETE FROM blocked_addresses');
  await run('DELETE FROM webhook_receipts');
});

function run(statement: string, values: unknown[] = []): Promise<Record<string, unknown>[]> {
  return database.write((sql) => sql.query(statement, values));
}
function queue(changes: Partial<EmailRequest> = {}): Promise<string> {
  return database.write((sql) => queueEmail(sql, { id: randomUUID(), workspaceId, to: 'ada@example.com', content: CONTENT, dedupeKey: 'video-ready:1', ...changes }));
}
const sendNext = (from = 'Briefrender <hello@example.com>'): Promise<boolean> =>
  sendNextEmail({ database, sender, from, stop: new AbortController().signal, log: (line) => logged.push(line) });
const makeDue = (): Promise<unknown> => run('UPDATE emails SET next_attempt_at = now()');
const status = (dedupeKey = 'video-ready:1') => database.readSnapshot((sql) => readEmailStatus(sql, workspaceId, dedupeKey));
const row = async (): Promise<Record<string, unknown>> => (await run('SELECT * FROM emails'))[0];

let eventNumber = 0;
async function report(type: string, details: Record<string, unknown> = {}, at = '2026-12-28T10:00:00.000Z', emailId?: string): Promise<WebhookOutcome> {
  eventNumber += 1;
  const id = emailId ?? String((await row())?.id);
  const body = JSON.stringify({ type, created_at: at, data: { email_id: 'provider-1', to: ['ada@example.com'], tags: { briefrender_email: id }, ...details } });
  await storeReceipt(database, ORIGIN, { eventId: `evt-${eventNumber}`, eventType: type }, body);
  const receipt = await claimReceipt(database, [ORIGIN], 60_000);
  assert.ok(receipt);
  return resendEventHandler(database)(receipt, { signal: new AbortController().signal });
}

test('a queued mail is sent once, and its content is gone afterwards', async () => {
  assert.equal(await queue(), 'queued');
  assert.equal(await sendNext(), true);
  assert.deepEqual([sent[0].to, sent[0].from, sent[0].text], ['ada@example.com', 'Briefrender <hello@example.com>', 'secret link']);
  assert.deepEqual(await status(), { state: 'sent', delivery: null });
  assert.doesNotMatch(JSON.stringify(await row()), /secret link/);
  assert.equal(await sendNext(), false);
  assert.doesNotMatch(logged.join('\n'), /ada|secret/);
});

test('a mail belongs to the change it is about: when that is not saved, there is no mail', async () => {
  await assert.rejects(database.write(async (sql) => {
    await queueEmail(sql, { id: randomUUID(), workspaceId, to: 'ada@example.com', content: CONTENT, dedupeKey: 'video-ready:1' });
    throw new Error('not saved');
  }));
  assert.equal(await sendNext(), false);
});

test('the same thing is told once', async () => {
  await queue();
  assert.equal(await queue(), 'already_queued');
  await sendNext();
  assert.equal(await queue(), 'already_queued');
  assert.equal(await sendNext(), false);
});

test('an address that is none is refused before it reaches the table', async () => {
  for (const to of ['', 'ada', 'ada@', 'a b@example.com', 'ada@example.com, eve@example.com', 'Ada <ada@example.com>', 'ada@example.com\r\nBcc: eve@example.com', `${'a'.repeat(250)}@example.com`]) {
    assert.equal(await queue({ to }), 'invalid_address');
  }
  assert.equal(await row(), undefined);
});

test('a try that fails is repeated as exactly the same mail', async () => {
  await queue();
  result = async () => ({ kind: 'try_again', reason: 'no answer', mayBeTaken: true, afterMs: null });
  await sendNext();
  assert.equal(await sendNext(), false);
  await makeDue();
  result = async () => { throw new Error('about ada@example.com'); };
  await sendNext('Somebody else <other@example.com>');
  assert.deepEqual(sent[1], sent[0]);
  assert.deepEqual(await status(), { state: 'queued', delivery: null });
  assert.doesNotMatch(String((await row()).problem), /ada/);
});

test('a mail is not repeated once the provider may have forgotten it', async () => {
  await queue();
  result = async () => ({ kind: 'try_again', reason: 'no answer', mayBeTaken: true, afterMs: null });
  await sendNext();
  await run("UPDATE emails SET next_attempt_at = now(), first_attempt_at = now() - interval '23 hours 1 minute'");
  assert.equal(await sendNext(), true);
  assert.equal(sent.length, 1);
  assert.equal((await status())?.state, 'gave_up');
});

test('a mail that was certainly not taken waits until the settings are right, and then goes out with them', async () => {
  await queue();
  result = async () => ({ kind: 'try_again', reason: 'wrong key', mayBeTaken: false, afterMs: null });
  await sendNext('Wrong <wrong@example.com>');
  await run("UPDATE emails SET next_attempt_at = now(), created_at = now() - interval '2 days'");
  await sendNext('Wrong <wrong@example.com>');
  await makeDue();
  result = async () => ({ kind: 'accepted', providerMessageId: 'provider-1' });
  await sendNext('Right <right@example.com>');
  assert.equal(sent[2].from, 'Right <right@example.com>');
  assert.equal((await status())?.state, 'sent');
});

test('one attempt that may have worked counts, whatever later attempts say', async () => {
  await queue();
  result = async () => ({ kind: 'try_again', reason: 'no answer', mayBeTaken: true, afterMs: null });
  await sendNext();
  await makeDue();
  result = async () => ({ kind: 'try_again', reason: 'too busy', mayBeTaken: false, afterMs: null });
  await sendNext('Other <other@example.com>');
  assert.equal(sent[1].from, sent[0].from);
  await run("UPDATE emails SET next_attempt_at = now(), first_attempt_at = now() - interval '24 hours'");
  await sendNext();
  assert.equal(sent.length, 2);
  assert.deepEqual([(await row()).state, (await row()).problem], ['gave_up', 'too busy']);
});

test('after a week nobody needs the mail any more', async () => {
  await queue();
  await run("UPDATE emails SET created_at = now() - interval '8 days'");
  await sendNext();
  assert.equal((await status())?.state, 'gave_up');
  assert.equal(sent.length, 0);
});

test('a service that asks for a very long wait is asked again within two hours', async () => {
  await queue();
  result = async () => ({ kind: 'try_again', reason: 'too busy', mayBeTaken: false, afterMs: 900_000_000 });
  await sendNext();
  assert.deepEqual(await run("SELECT next_attempt_at < now() + interval '121 minutes' AS soon FROM emails"), [{ soon: true }]);
});

test('a mail that nobody could send for days still goes out, when it was never tried', async () => {
  await queue();
  await run("UPDATE emails SET created_at = now() - interval '3 days', next_attempt_at = now() - interval '3 days'");
  await sendNext();
  assert.equal(sent.length, 1);
});

test('a mail that has become useless, or was called off, is not sent', async () => {
  await queue({ uselessAfter: new Date(Date.now() - 1000) });
  await sendNext();
  assert.equal((await status())?.state, 'cancelled');
  await queue({ dedupeKey: 'invitation:1' });
  assert.equal(await database.write((sql) => cancelEmail(sql, workspaceId, 'invitation:1')), true);
  assert.equal(await sendNext(), false);
  assert.equal(await database.write((sql) => cancelEmail(sql, workspaceId, 'invitation:1')), false);
  assert.equal(sent.length, 0);
});

test('a refused mail stays refused', async () => {
  await queue();
  result = async () => ({ kind: 'refused', reason: 'Resend answered 422 validation_error' });
  await sendNext();
  assert.equal((await status())?.state, 'refused');
});

test('when a worker dies while it sends, another repeats the mail under the same id', async () => {
  await queue();
  result = async () => {
    if (sent.length === 1) {
      await makeDue(); // As if the lease had run out.
      await sendNext();
      return { kind: 'refused', reason: 'from the first worker' };
    }
    return { kind: 'accepted', providerMessageId: 'provider-1' };
  };
  await sendNext();
  assert.deepEqual(sent[1], sent[0]);
  assert.equal((await status())?.state, 'sent');
});

test('reports in any order give the same end', async () => {
  await queue();
  await sendNext();
  assert.deepEqual(await report('email.delivered'), { kind: 'processed' });
  await report('email.delivery_delayed');
  assert.equal((await status())?.delivery, 'delivered');
  await report('email.complained');
  await report('email.delivered');
  assert.equal((await status())?.delivery, 'complained');
});

test('a report about a mail whose answer was lost settles it', async () => {
  await queue();
  result = async () => ({ kind: 'try_again', reason: 'no answer', mayBeTaken: true, afterMs: null });
  await sendNext();
  await report('email.sent');
  assert.deepEqual(await status(), { state: 'sent', delivery: null });
  assert.doesNotMatch(JSON.stringify(await row()), /secret link/);
  await makeDue();
  assert.equal(await sendNext(), false);
});

test('a report wins over a repeat that was refused', async () => {
  await queue();
  result = async () => ({ kind: 'refused', reason: 'Resend answered 409 invalid_idempotent_request' });
  await sendNext();
  await report('email.delivered');
  assert.deepEqual(await status(), { state: 'sent', delivery: 'delivered' });
});

test('after a permanent bounce, a complaint or a suppression nothing more goes to that address', async () => {
  const reports: [string, Record<string, unknown>][] = [
    ['email.bounced', { bounce: { type: 'Permanent' } }], ['email.complained', {}], ['email.suppressed', {}],
  ];
  for (const [type, details] of reports) {
    await run('DELETE FROM emails');
    await run('DELETE FROM blocked_addresses');
    await queue();
    await sendNext();
    sent = [];
    await report(type, details);
    await queue({ dedupeKey: 'video-ready:2', to: 'Ada@Example.com' });
    await sendNext();
    assert.equal((await status('video-ready:2'))?.state, 'blocked', type);
    assert.equal(sent.length, 0);
  }
});

test('a temporary bounce blocks nothing', async () => {
  await queue();
  await sendNext();
  await report('email.bounced', { bounce: { type: 'Temporary' } });
  assert.equal((await status())?.delivery, 'bounced');
  assert.equal((await run('SELECT 1 FROM blocked_addresses')).length, 0);
});

test('an address taken off the list at Resend may be written to again, unless newer news says no', async () => {
  await queue();
  await sendNext();
  await report('email.complained', {}, '2026-12-28T10:00:00.000Z');
  await report('suppression.removed', { email: 'Ada@example.com' }, '2026-12-28T09:00:00.000Z');
  assert.equal((await run('SELECT is_blocked FROM blocked_addresses'))[0].is_blocked, true);
  await report('suppression.removed', { email: 'Ada@example.com' }, '2026-12-28T11:00:00.000Z');
  assert.equal((await run('SELECT is_blocked FROM blocked_addresses'))[0].is_blocked, false);
});

test('an address that we never wrote to is not kept', async () => {
  assert.deepEqual(await report('suppression.removed', { email: 'eve@example.com' }), { kind: 'processed' });
  assert.equal((await run('SELECT 1 FROM blocked_addresses')).length, 0);
});

test('a removal that comes before the block it is about still wins', async () => {
  await queue();
  await sendNext();
  await report('suppression.removed', { email: 'ada@example.com' }, '2026-12-28T11:00:00.000Z');
  await report('email.complained', {}, '2026-12-28T10:00:00.000Z');
  assert.equal((await run('SELECT is_blocked FROM blocked_addresses'))[0].is_blocked, false);
  await run("UPDATE blocked_addresses SET changed_at = now() - interval '31 days'");
  await forgetOldEmails(database);
  assert.equal((await run('SELECT 1 FROM blocked_addresses')).length, 0);
});

test('tags are read in either form', async () => {
  await queue();
  await sendNext();
  const { id } = await row();
  await report('email.delivered', { tags: [{ name: 'briefrender_email', value: id }] });
  assert.equal((await status())?.delivery, 'delivered');
});

test('reports about mail that is not ours, and of other kinds, are ignored', async () => {
  assert.deepEqual(await report('email.delivered', {}, undefined, randomUUID()), { kind: 'ignored' });
  assert.deepEqual(await report('email.bounced', { tags: undefined, bounce: { type: 'Permanent' } }), { kind: 'ignored' });
  assert.deepEqual(await report('email.delivered', { tags: 7, email_id: null }), { kind: 'ignored' });
  assert.deepEqual(await report('domain.updated', {}), { kind: 'ignored' });
  assert.equal((await run('SELECT 1 FROM blocked_addresses')).length, 0);
});

test('a report about our mail in an unknown form waits for a person', async () => {
  await queue();
  assert.equal((await report('email.delivered', {}, 'yesterday')).kind, 'needs_attention');
});

test('an erased person leaves no address behind, and gets no more mail', async () => {
  await queue();
  await sendNext();
  await queue({ dedupeKey: 'video-ready:2' });
  await report('email.complained');
  await database.write((sql) => forgetEmailsTo(sql, 'Ada@example.com'));
  assert.equal(await sendNext(), false);
  assert.deepEqual(await run('SELECT DISTINCT to_address FROM emails'), [{ to_address: null }]);
  assert.equal((await run('SELECT 1 FROM blocked_addresses')).length, 0);
});

test('old mail is forgotten, and mail that still waits is not', async () => {
  await queue();
  await sendNext();
  await queue({ dedupeKey: 'video-ready:2' });
  await run("UPDATE emails SET created_at = now() - interval '31 days', settled_at = settled_at - interval '31 days'");
  await forgetOldEmails(database);
  assert.deepEqual(await run('SELECT dedupe_key FROM emails'), [{ dedupe_key: 'video-ready:2' }]);
});
