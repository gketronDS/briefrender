// From the first press on "Choose a plan" to a plan that works: a real database, the real library
// of Stripe, and a pretend Stripe that answers late, twice, or not at all.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { askAgainWhereDue, askStripe } from '../src/billing/ask-stripe.ts';
import type { BillingPrincipal, BillingServices } from '../src/billing/billing-services.ts';
import { listPlansForSale, readBilling } from '../src/billing/billing-view.ts';
import { openPortal, startCheckout } from '../src/billing/checkout.ts';
import type { AddressResult } from '../src/billing/checkout.ts';
import { applyStripeWebhook } from '../src/billing/stripe-webhook.ts';
import type { SqlRunner } from '../src/db/database.ts';
import { createTestBilling, createWorkspace } from '../src/testing/billing-services.ts';
import type { TestBilling } from '../src/testing/billing-services.ts';
import { PaymentServiceError } from '../src/billing/payment-service.ts';
import { startPretendStripe } from '../src/testing/pretend-stripe.ts';
import type { PretendStripe } from '../src/testing/pretend-stripe.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const NOW = new Date('2027-01-15T12:00:00Z');
const PERIOD = { periodStart: new Date('2027-01-15T12:00:00Z'), periodEnd: new Date('2027-02-15T12:00:00Z') };
const HOUR_MS = 60 * 60 * 1000;

let testDatabase: TestDatabase;
let stripe: PretendStripe;
let billing: TestBilling;
let services: BillingServices;
let owner: BillingPrincipal;

before(async () => { testDatabase = await createTestDatabase({ migrated: true }); });
after(() => testDatabase.drop());
beforeEach(async () => {
  stripe = await startPretendStripe();
  await testDatabase.database.write((sql) => sql.query('TRUNCATE billing_accounts CASCADE'));
  billing = createTestBilling(testDatabase.database, stripe, NOW);
  services = billing.services;
  owner = await createWorkspace(testDatabase.database);
});
afterEach(() => stripe.close());

function pageOf(result: AddressResult): string {
  assert.ok(result.status === 'ready', JSON.stringify(result));
  return result.url.split('/').at(-1) ?? '';
}
const codeOf = (result: AddressResult): string => (result.status === 'refused' ? result.refusal.code : result.status);
const openPages = (): string[] => [...stripe.pages.values()].filter(({ status }) => status === 'open').map(({ id }) => id);
const stateNow = async (): Promise<string> => (await readBilling(services, owner)).state;

async function pay(planKey = 'individual', status = 'active'): Promise<string> {
  const id = `sub_${randomUUID().replaceAll('-', '')}`;
  stripe.pay(pageOf(await startCheckout(services, owner, planKey)), { id, status, ...PERIOD });
  return id;
}

function customerId(): string {
  const [page] = stripe.pages.values();
  return page.customer;
}

function message(type: string, changes: { customer?: string | null; livemode?: boolean } = {}): string {
  const customer = changes.customer === undefined ? customerId() : changes.customer;
  return JSON.stringify({ id: 'evt_1', type, livemode: changes.livemode ?? false, data: { object: { customer } } });
}
const nothingMore = async (): Promise<void> => {};

test('paying gives the plan only once Stripe itself says so', async () => {
  const subscription = await pay();
  assert.equal(await stateNow(), 'none');
  assert.deepEqual(await applyStripeWebhook(services, message('invoice.paid'), nothingMore), { kind: 'processed' });
  const view = await readBilling(services, owner);
  assert.deepEqual([view.plan?.key, view.plan?.videosUsed, view.plan?.renews, view.freeVideo], ['individual', 0, true, 'available']);
  stripe.subscriptions.delete(subscription);
  await applyStripeWebhook(services, message('customer.subscription.deleted'), nothingMore);
  assert.equal(await stateNow(), 'none');
});

test('a message is not believed for what it says: the same one twice, or late, changes nothing', async () => {
  const subscription = await pay();
  await applyStripeWebhook(services, message('customer.subscription.created'), nothingMore);
  const found = stripe.subscriptions.get(subscription);
  assert.ok(found);
  found.status = 'canceled';
  await applyStripeWebhook(services, message('customer.subscription.deleted'), nothingMore);
  await applyStripeWebhook(services, message('invoice.paid'), nothingMore);
  await applyStripeWebhook(services, message('customer.subscription.created'), nothingMore);
  assert.equal(await stateNow(), 'none');
});

test('messages about others, the live side or other things are ignored; refunds wait for a person', async () => {
  await pay();
  const apply = async (body: string): Promise<string> => (await applyStripeWebhook(services, body, nothingMore)).kind;
  assert.equal(await apply(message('invoice.paid', { customer: 'cus_somebody_else' })), 'ignored');
  assert.equal(await apply(message('charge.refunded', { customer: 'cus_somebody_else' })), 'ignored');
  assert.equal(await apply(message('invoice.paid', { livemode: true })), 'ignored');
  assert.equal(await apply(message('customer.updated')), 'ignored');
  assert.equal(await apply(message('charge.refunded')), 'needs_attention');
  assert.equal(await apply(message('charge.dispute.created', { customer: null })), 'needs_attention');
  assert.equal(await apply('not a message'), 'needs_attention');
  assert.equal(await stateNow(), 'none');
});

test('the change and the note that a message is done are kept together or not at all', async () => {
  await pay();
  const failing = async (sql: SqlRunner): Promise<void> => { await sql.query('SELECT 1'); throw new Error('the program stops here'); };
  await assert.rejects(applyStripeWebhook(services, message('invoice.paid'), failing), /stops here/);
  assert.equal(await stateNow(), 'none');
  await applyStripeWebhook(services, message('invoice.paid'), nothingMore);
  assert.equal(await stateNow(), 'plan');
});

test('a slow old answer does not replace a newer one', async () => {
  const subscription = await pay();
  let result = '';
  // The first question was answered 'active' by Stripe, but that answer is still on its way.
  stripe.beforeNextAnswer(async () => {
    const found = stripe.subscriptions.get(subscription);
    assert.ok(found);
    found.status = 'canceled';
    result = await askStripe(services, owner.workspaceId);
  });
  assert.equal(await askStripe(services, owner.workspaceId), 'overtaken');
  assert.equal(result, 'updated');
  assert.equal(await stateNow(), 'none');
});

test('a newer question that failed does not throw away an older answer', async () => {
  await pay();
  stripe.beforeNextAnswer(async () => {
    await assert.rejects(askStripe({ ...services, payments: { ...services.payments, listSubscriptions: async () => { throw new Error('no answer'); } } }, owner.workspaceId));
  });
  assert.equal(await askStripe(services, owner.workspaceId), 'updated');
  assert.equal(await stateNow(), 'plan');
});

test('two presses, two tabs and a lost answer lead to one payment page', async () => {
  stripe.beforeNextAnswer((response) => { response.destroy(); });
  const first = pageOf(await startCheckout(services, owner, 'individual'));
  assert.equal(pageOf(await startCheckout(services, owner, 'individual')), first);
  assert.equal(stripe.pages.size, 1);
});

test('presses at the same moment never leave two pages that could both be paid', async () => {
  const results = await Promise.all(['individual', 'individual', 'individual'].map((plan) => startCheckout(services, owner, plan)));
  const pages = results.filter(({ status }) => status === 'ready').map(pageOf);
  assert.ok(pages.length > 0);
  assert.equal(new Set(pages).size, 1);
  assert.equal(openPages().length, 1);
});

test('different plans pressed at the same moment never leave two pages that somebody was given', async () => {
  for (let run = 1; run <= 25; run += 1) {
    const person = await createWorkspace(testDatabase.database);
    const results = await Promise.all(['individual', 'team', 'individual', 'team'].map((plan) => startCheckout(services, person, plan)));
    const given = new Set(results.filter(({ status }) => status === 'ready').map(pageOf));
    const payable = openPages().filter((id) => given.has(id));
    assert.ok(payable.length <= 1, `run ${run}: ${payable.length} pages can be paid`);
  }
});

test('another plan closes the page of the first', async () => {
  const first = pageOf(await startCheckout(services, owner, 'individual'));
  const second = pageOf(await startCheckout(services, owner, 'team'));
  assert.notEqual(first, second);
  assert.deepEqual(openPages(), [second]);
});

test('when somebody pays at the moment of choosing another plan, no second page opens', async () => {
  const first = pageOf(await startCheckout(services, owner, 'individual'));
  // Read as open, and paid before it could be closed.
  stripe.beforeNextAnswer(() => { stripe.pay(first, { id: 'sub_first', status: 'active', ...PERIOD }); });
  assert.equal(codeOf(await startCheckout(services, owner, 'team')), 'already_subscribed');
  assert.deepEqual(openPages(), []);
});

test('while a payment is being confirmed nobody is asked to pay again', async () => {
  const subscription = await pay('individual', 'incomplete');
  assert.equal(codeOf(await startCheckout(services, owner, 'individual')), 'payment_being_confirmed');
  const found = stripe.subscriptions.get(subscription);
  assert.ok(found);
  found.status = 'incomplete_expired';
  assert.equal(codeOf(await startCheckout(services, owner, 'individual')), 'ready');
});

test('a payment that Stripe does not list yet is waited for too', async () => {
  const subscription = await pay();
  stripe.subscriptions.delete(subscription);
  assert.equal(codeOf(await startCheckout(services, owner, 'individual')), 'payment_being_confirmed');
});

test('a page whose time is over is replaced', async () => {
  const first = pageOf(await startCheckout(services, owner, 'individual'));
  const page = stripe.pages.get(first);
  assert.ok(page);
  page.status = 'expired';
  assert.notEqual(pageOf(await startCheckout(services, owner, 'individual')), first);
});

test('an unanswered request from yesterday is not sent again with its old key', async () => {
  await startCheckout(services, owner, 'individual');
  await testDatabase.database.write((sql) => sql.query('UPDATE checkouts SET stripe_session_id = NULL'));
  billing.setNow(new Date(NOW.getTime() + 24 * HOUR_MS));
  pageOf(await startCheckout(services, owner, 'individual'));
  const states = await testDatabase.database.readSnapshot((sql) => sql.query<{ state: string }>('SELECT state FROM checkouts ORDER BY created_at'));
  assert.deepEqual(states.map(({ state }) => state), ['closed', 'open']);
});

test('only somebody who manages payments can pay or open the portal', async () => {
  const member = { ...owner, actor: 'member' };
  assert.equal(codeOf(await startCheckout(services, member, 'individual')), 'not_allowed');
  assert.equal(codeOf(await openPortal(services, member)), 'not_allowed');
  assert.deepEqual(stripe.requests, []);
});

test('refuses a plan that is not for sale, and a portal for somebody who never paid', async () => {
  assert.equal(codeOf(await startCheckout(services, owner, 'price_individual')), 'unknown_plan');
  assert.equal(codeOf(await startCheckout({ ...services, planPrices: {} }, owner, 'individual')), 'unknown_plan');
  assert.equal(codeOf(await openPortal(services, owner)), 'no_customer');
});

test('the portal opens for a customer', async () => {
  await startCheckout(services, owner, 'individual');
  assert.deepEqual(await openPortal(services, owner), { status: 'ready', url: `https://billing.example/${customerId()}` });
});

test('a customer of the test side is never used on the live side', async () => {
  await pay();
  const live: BillingServices = { ...services, payments: { ...services.payments, mode: 'live' } };
  assert.equal(codeOf(await startCheckout(live, owner, 'individual')), 'wrong_mode');
  assert.equal(await askStripe(live, owner.workspaceId), 'wrong_mode');
});

test('a price Stripe does not know is reported, and a corrected one works afterwards', async () => {
  const mistaken = { ...services, planPrices: { individual: ['wrong'] } };
  assert.equal(codeOf(await startCheckout(mistaken, owner, 'individual')), 'payments_unavailable');
  assert.deepEqual(billing.problems, ['Stripe refused a request (400, resource_missing).']);
  pageOf(await startCheckout(services, owner, 'individual'));
});

test('an error of Stripe, which it repeats for the same key, does not block the next try', async () => {
  for (let step = 1; step <= 2; step += 1) { // First the customer fails, then the page.
    stripe.failNext(500);
    assert.equal(codeOf(await startCheckout(services, owner, 'individual')), 'payments_unavailable');
    stripe.failNext(400);
    assert.equal(codeOf(await startCheckout(services, owner, 'individual')), 'payments_unavailable');
    if (step === 1) {
      const customer = await services.payments.createCustomer(owner.workspaceId);
      await testDatabase.database.write((sql) => sql.query(
        "UPDATE billing_accounts SET stripe_customer_id = $2, stripe_mode = 'test' WHERE workspace_id = $1", [owner.workspaceId, customer],
      ));
    }
  }
  pageOf(await startCheckout(services, owner, 'individual'));
});

test('a refused request leaves the page that another one just gave out', async () => {
  await startCheckout(services, owner, 'individual');
  const [given] = openPages();
  // This request began before the page was noted, and is refused after.
  await testDatabase.database.write((sql) => sql.query('UPDATE checkouts SET stripe_session_id = NULL'));
  const refusing: BillingServices = { ...services, payments: { ...services.payments, async openPaymentPage() {
    await testDatabase.database.write((sql) => sql.query('UPDATE checkouts SET stripe_session_id = $1', [given]));
    throw new PaymentServiceError('refused', 'refused');
  } } };
  assert.equal(codeOf(await startCheckout(refusing, owner, 'individual')), 'payments_unavailable');
  assert.equal(pageOf(await startCheckout(services, owner, 'individual')), given);
});

test('a page made for a checkout that was closed meanwhile is given to nobody', async () => {
  // Stripe has made the page, and its answer waits while another tab chooses the other plan.
  await startCheckout(services, owner, 'individual');
  await testDatabase.database.write((sql) => sql.query("UPDATE checkouts SET state = 'closed'"));
  let other = '';
  stripe.beforeNextAnswer(async () => { other = pageOf(await startCheckout(services, owner, 'team')); });
  const given = pageOf(await startCheckout(services, owner, 'individual'));
  assert.equal(stripe.pages.get(other)?.status, 'expired');
  const [open] = await testDatabase.database.readSnapshot((sql) => sql.query<{ stripe_session_id: string }>("SELECT stripe_session_id FROM checkouts WHERE state = 'open'"));
  assert.equal(open.stripe_session_id, given);
});

test('whoever pays an earlier price of a plan keeps the plan', async () => {
  const id = await pay('team');
  const found = stripe.subscriptions.get(id);
  assert.ok(found);
  found.price = 'price_team_earlier';
  await askStripe(services, owner.workspaceId);
  assert.equal((await readBilling(services, owner)).plan?.key, 'team');
});

test('the days of grace count from the first time a payment is late, not from each message', async () => {
  const id = await pay();
  const found = stripe.subscriptions.get(id);
  assert.ok(found);
  found.status = 'past_due';
  await applyStripeWebhook(services, message('invoice.payment_failed'), nothingMore);
  assert.equal((await readBilling(services, owner)).plan?.isPaymentLate, true);
  billing.setNow(new Date(NOW.getTime() + 6 * 24 * HOUR_MS));
  await applyStripeWebhook(services, message('invoice.payment_failed'), nothingMore);
  assert.equal(await stateNow(), 'plan');
  billing.setNow(new Date(NOW.getTime() + 7 * 24 * HOUR_MS));
  assert.equal(await stateNow(), 'payment_problem');
  assert.equal(codeOf(await startCheckout(services, owner, 'team')), 'payment_problem');
});

test('a paid price that belongs to no plan allows nothing and is reported', async () => {
  await pay();
  await askStripe({ ...services, planPrices: { team: ['price_team'] } }, owner.workspaceId);
  assert.equal(await stateNow(), 'plan_not_recognised');
  assert.equal(billing.problems.length, 1);
});

test('a payment whose message never came is found by asking again', async () => {
  await pay();
  assert.deepEqual(await askAgainWhereDue(services, { olderThanMs: HOUR_MS, atMost: 10 }), { updated: 1, failed: 0 });
  assert.equal(await stateNow(), 'plan');
  assert.deepEqual(await askAgainWhereDue(services, { olderThanMs: HOUR_MS, atMost: 10 }), { updated: 0, failed: 0 });
});

test('the plans show the price that Stripe will charge', async () => {
  const [first, second] = await listPlansForSale(services);
  assert.deepEqual([first.name, first.price.amount, second.name], ['Individual', 1900, 'Team']);
});
