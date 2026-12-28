// The real library of Stripe against a pretend Stripe on this computer.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startPretendStripe } from '../testing/pretend-stripe.ts';
import type { PretendStripe } from '../testing/pretend-stripe.ts';
import { PaymentServiceError } from './payment-service.ts';
import type { PaymentService } from './payment-service.ts';
import { openStripePayments } from './stripe-payments.ts';

const START = new Date('2027-01-01T00:00:00Z');
const END = new Date('2027-02-01T00:00:00Z');
let stripe: PretendStripe;
let payments: PaymentService;

before(async () => {
  stripe = await startPretendStripe();
  payments = openStripePayments({ secretKey: 'sk_test_notreal', mode: 'test', returnUrl: 'https://app.example/billing?tab=plan', server: stripe.server });
});
after(() => stripe.close());

test('the same request for a page gives the same page, also after a lost answer', async () => {
  const request = { checkoutId: 'one', workspaceId: 'w', customerId: 'cus_a', priceId: 'price_team' };
  stripe.beforeNextAnswer((response) => { response.destroy(); });
  const first = await payments.openPaymentPage(request);
  assert.deepEqual(await payments.openPaymentPage(request), first);
  assert.equal(first.state, 'open');
  assert.equal(stripe.pages.size, 1);
});

test('reads every subscription, also ended ones and those on a later page', async () => {
  for (const [id, status] of [['sub_1', 'canceled'], ['sub_2', 'canceled'], ['sub_3', 'active']]) {
    stripe.subscriptions.set(id, { id, customer: 'cus_b', status, price: 'price_team', periodStart: START, periodEnd: END, cancelAtPeriodEnd: true });
  }
  const found = await payments.listSubscriptions('cus_b');
  assert.deepEqual(found.map(({ id }) => id), ['sub_1', 'sub_2', 'sub_3']);
  assert.deepEqual(found[2], { id: 'sub_3', status: 'active', priceId: 'price_team', periodStart: START, periodEnd: END, endsAt: END });
});

test('reads when a subscription ends, and names no price when it holds two', async () => {
  const common = { customer: 'cus_c', price: 'price_team', periodStart: START, periodEnd: END };
  const later = new Date('2027-06-01T00:00:00Z');
  stripe.subscriptions.set('sub_later', { ...common, id: 'sub_later', status: 'active', cancelAt: later, secondPrice: 'price_other' });
  stripe.subscriptions.set('sub_ended', { ...common, id: 'sub_ended', status: 'canceled' });
  const [first, second] = await payments.listSubscriptions('cus_c');
  assert.deepEqual([first.endsAt, first.priceId], [later, null]);
  assert.deepEqual([second.endsAt, second.priceId], [END, 'price_team']);
});

test('409 and 429 do not count as refused', async () => {
  for (const status of [409, 429]) {
    const request = { checkoutId: `status-${status}`, workspaceId: 'w', customerId: 'cus_a', priceId: 'price_team' };
    stripe.failNext(status);
    await assert.rejects(payments.openPaymentPage(request), (error) => error instanceof PaymentServiceError && error.code === 'no_answer');
  }
});

test('a closed page cannot be closed again', async () => {
  const page = await payments.openPaymentPage({ checkoutId: 'two', workspaceId: 'w', customerId: 'cus_a', priceId: 'price_team' });
  await payments.closePaymentPage(page.id);
  assert.equal((await payments.readPaymentPage(page.id)).state, 'expired');
  await assert.rejects(payments.closePaymentPage(page.id), (error) => error instanceof PaymentServiceError && error.code === 'refused');
});

test('reads the price that will be charged', async () => {
  assert.deepEqual(await payments.readPrice('price_team'), { amount: 1900, currency: 'usd', interval: 'month', intervalCount: 1 });
});

test('an error keeps nothing of what Stripe wrote', async () => {
  await assert.rejects(payments.readPaymentPage('cs_unknown'), (error) => {
    assert.ok(error instanceof PaymentServiceError);
    assert.equal(error.code, 'refused');
    assert.equal(error.message, 'Stripe refused a request (404, resource_missing).');
    assert.equal(error.cause, undefined);
    return true;
  });
});

test('a server that is down is no answer', async () => {
  const gone = await startPretendStripe();
  await gone.close();
  const lost = openStripePayments({ secretKey: 'sk_test_notreal', mode: 'test', returnUrl: 'https://app.example', server: gone.server });
  await assert.rejects(lost.readPrice('price_team'), (error) => error instanceof PaymentServiceError && error.code === 'no_answer');
});
