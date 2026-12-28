import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TEST_POLICY } from '../testing/billing-services.ts';
import { entitlementOf } from './entitlement.ts';
import type { KnownSubscription } from './entitlement.ts';

const START = new Date('2027-01-01T00:00:00Z');
const END = new Date('2027-02-01T00:00:00Z');
const MIDDLE = new Date('2027-01-15T00:00:00Z');

function subscription(changes: Partial<KnownSubscription> = {}): KnownSubscription {
  return { status: 'active', planKey: 'individual', periodStart: START, periodEnd: END, endsAt: null, pastDueSince: changes.status === 'past_due' ? START : null, ...changes };
}
const kindAt = (now: Date, ...subscriptions: KnownSubscription[]): string => entitlementOf(subscriptions, TEST_POLICY, now).kind;

test('no subscription allows nothing', () => {
  assert.equal(kindAt(MIDDLE), 'none');
});

test('each status of Stripe is a plan, a payment problem, or nothing', () => {
  const expected = {
    active: 'plan', trialing: 'plan', past_due: 'payment_problem', unpaid: 'payment_problem', paused: 'payment_problem',
    incomplete: 'none', incomplete_expired: 'none', canceled: 'none', something_new: 'none',
  };
  for (const [status, kind] of Object.entries(expected)) {
    assert.equal(kindAt(MIDDLE, subscription({ status })), kind, status);
  }
});

test('a paid plan goes on for one day after its period, in case the renewal is heard of late', () => {
  assert.equal(kindAt(new Date('2027-02-01T23:59:59Z'), subscription()), 'plan');
  assert.equal(kindAt(new Date('2027-02-02T00:00:00Z'), subscription()), 'none');
});

test('a plan that will not renew stops on its last day, without the extra one', () => {
  assert.equal(kindAt(new Date('2027-01-31T23:59:59Z'), subscription({ endsAt: END })), 'plan');
  assert.equal(kindAt(END, subscription({ endsAt: END })), 'none');
});

test('after a failed renewal the days of grace count from when it was first late', () => {
  const late = subscription({ status: 'past_due' });
  const entitlement = entitlementOf([late], TEST_POLICY, new Date('2027-01-07T23:59:59Z'));
  assert.ok(entitlement.kind === 'plan' && entitlement.isPaymentLate);
  assert.equal(kindAt(new Date('2027-01-08T00:00:00Z'), late), 'payment_problem');
});

test('a charge that fails late in a paid month has its full days of grace too', () => {
  const late = subscription({ status: 'past_due', pastDueSince: new Date('2027-01-20T00:00:00Z') });
  assert.equal(kindAt(new Date('2027-01-26T00:00:00Z'), late), 'plan');
});

test('a plan that stops in a later period still renews until then', () => {
  const entitlement = entitlementOf([subscription({ endsAt: new Date('2027-04-01T00:00:00Z') })], TEST_POLICY, MIDDLE);
  assert.ok(entitlement.kind === 'plan' && entitlement.renews);
});

test('a paid price of no plan allows nothing, but is not taken for no plan', () => {
  assert.equal(kindAt(MIDDLE, subscription({ planKey: null })), 'plan_not_recognised');
  assert.equal(kindAt(MIDDLE, subscription({ planKey: 'a plan of last year' })), 'plan_not_recognised')
  assert.equal(kindAt(MIDDLE, subscription({ planKey: null, status: 'canceled' })), 'none');
});

test('of two paid plans the larger one counts, and an unpaid one takes nothing away', () => {
  const entitlement = entitlementOf([subscription(), subscription({ planKey: 'team' }), subscription({ status: 'unpaid' })], TEST_POLICY, MIDDLE);
  assert.ok(entitlement.kind === 'plan');
  assert.equal(entitlement.plan.key, 'team');
});
