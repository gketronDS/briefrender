// What the subscriptions of a workspace allow at this moment. Only reads what it is given.
import { findPlan } from './commercial-policy.ts';
import type { CommercialPolicy, Plan } from './commercial-policy.ts';

export interface KnownSubscription {
  status: string;
  planKey: string | null;
  periodStart: Date;
  periodEnd: Date;
  endsAt: Date | null;
  // Null unless its status is 'past_due'.
  pastDueSince: Date | null;
}

export interface PlanEntitlement {
  kind: 'plan';
  plan: Plan;
  // Videos are counted from here.
  countedFrom: Date;
  validUntil: Date;
  // True during the days of grace.
  isPaymentLate: boolean;
  renews: boolean;
}

export type Entitlement =
  | PlanEntitlement
  // There is a subscription, but it is not paid for. Somebody has to act in Stripe's portal.
  | { kind: 'payment_problem' }
  // Somebody pays, but for a price that belongs to none of our plans. That is our mistake to repair.
  | { kind: 'plan_not_recognised' }
  | { kind: 'none' };

const DAY_MS = 24 * 60 * 60 * 1000;
// A renewal is known only when Stripe's message has been worked through. A customer who pays on
// time must not be stopped because that takes a while.
const RENEWAL_MAY_BE_LATE_MS = DAY_MS;
const PAID_STATUSES = ['active', 'trialing'];
// 'incomplete' is not among these: it is a first payment that is still being made, or was
// given up. Nothing has been bought yet.
const UNPAID_STATUSES = ['past_due', 'unpaid', 'paused'];

export function entitlementOf(subscriptions: readonly KnownSubscription[], policy: CommercialPolicy, now: Date): Entitlement {
  const allowed = subscriptions.map((subscription) => planOf(subscription, policy, now)).filter((plan) => plan !== null);
  if (allowed.length > 0) {
    // There should be one. If a second was bought by mistake, the customer gets the better of the two.
    return allowed.reduce((best, next) => (next.plan.videosPerPeriod > best.plan.videosPerPeriod ? next : best));
  }
  const isUnpaid = subscriptions.some(({ status }) => UNPAID_STATUSES.includes(status));
  if (isUnpaid) {
    return { kind: 'payment_problem' };
  }
  const isNotRecognised = subscriptions.some(({ status, planKey }) => PAID_STATUSES.includes(status) && findPlan(policy, planKey) === null);
  return isNotRecognised ? { kind: 'plan_not_recognised' } : { kind: 'none' };
}

function planOf(subscription: KnownSubscription, policy: CommercialPolicy, now: Date): PlanEntitlement | null {
  const plan = findPlan(policy, subscription.planKey);
  const validUntil = paidUntil(subscription, policy);
  if (plan === null || validUntil === null || now >= validUntil) {
    return null;
  }
  return {
    kind: 'plan',
    plan,
    countedFrom: subscription.periodStart,
    validUntil,
    isPaymentLate: subscription.status === 'past_due',
    // It may also stop later than this period. Until then it renews.
    renews: subscription.endsAt === null || subscription.endsAt > subscription.periodEnd,
  };
}

function paidUntil({ status, periodEnd, endsAt, pastDueSince }: KnownSubscription, policy: CommercialPolicy): Date | null {
  let until: Date | null = null;
  if (PAID_STATUSES.includes(status)) {
    until = new Date(periodEnd.getTime() + RENEWAL_MAY_BE_LATE_MS);
  } else if (status === 'past_due' && pastDueSince !== null) {
    until = new Date(pastDueSince.getTime() + policy.graceDays * DAY_MS);
  }
  const stopsEarlier = until !== null && endsAt !== null && endsAt < until;
  return stopsEarlier ? endsAt : until;
}

// Whether a second subscription must not be sold, because this one still runs or can be put right.
export function isStillRunning(status: string): boolean {
  return PAID_STATUSES.includes(status) || UNPAID_STATUSES.includes(status);
}
