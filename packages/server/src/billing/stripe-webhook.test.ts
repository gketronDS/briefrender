import assert from 'node:assert/strict';
import { test } from 'node:test';
import Stripe from 'stripe';
import { verifyStripeWebhook } from './stripe-webhook.ts';

const SECRET = 'whsec_notreal';
const NOW = new Date('2027-01-15T12:00:00Z');
const BODY = JSON.stringify({ id: 'evt_1', type: 'invoice.paid', livemode: false, data: { object: { customer: 'cus_1' } } });

function deliver(changes: { body?: string; signedBody?: string; secret?: string; signedAt?: Date; secrets?: string[] } = {}): object | null {
  const body = changes.body ?? BODY;
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload: changes.signedBody ?? body, secret: changes.secret ?? SECRET, timestamp: Math.floor((changes.signedAt ?? NOW).getTime() / 1000),
  });
  return verifyStripeWebhook({ body: Buffer.from(body), headers: { 'stripe-signature': signature }, now: NOW }, changes.secrets ?? [SECRET]);
}

test('accepts a message that Stripe signed', () => {
  assert.deepEqual(deliver(), { eventId: 'evt_1', eventType: 'invoice.paid' });
});

test('accepts either secret while one is being replaced', () => {
  assert.notEqual(deliver({ secrets: ['whsec_new', SECRET] }), null);
});

test('refuses another secret, a changed body, an old signature and no signature', () => {
  assert.equal(deliver({ secret: 'whsec_somebody' }), null);
  assert.equal(deliver({ signedBody: BODY.replace('cus_1', 'cus_2') }), null);
  assert.equal(deliver({ signedAt: new Date(NOW.getTime() - 301_000) }), null);
  assert.equal(verifyStripeWebhook({ body: Buffer.from(BODY), headers: {}, now: NOW }, [SECRET]), null);
  assert.equal(verifyStripeWebhook({ body: Buffer.from(BODY), headers: { 'stripe-signature': 'nonsense' }, now: NOW }, [SECRET]), null);
});

test('refuses everything when no secret is set', () => {
  assert.equal(deliver({ secrets: [] }), null);
  assert.equal(deliver({ secret: ' ', secrets: [''] }), null);
});

test('refuses a signed body that is no message', () => {
  assert.equal(deliver({ body: 'not json' }), null);
  assert.equal(deliver({ body: '{"id":"evt_1"}' }), null);
});
