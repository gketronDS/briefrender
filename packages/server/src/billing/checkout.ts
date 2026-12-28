// Leads somebody to Stripe's payment page, or to its portal. Nothing here gives a workspace
// anything: that it was paid for is known only from Stripe itself (ask-stripe.ts).
import type { SqlRunner } from '../db/database.ts';
import { askStripe } from './ask-stripe.ts';
import { lockBillingAccount, readBillingAccount, readSubscriptions } from './billing-rows.ts';
import { refused } from './billing-services.ts';
import type { BillingPrincipal, BillingServices, Refused } from './billing-services.ts';
import { isStillRunning } from './entitlement.ts';
import type { KnownSubscription } from './entitlement.ts';
import { findPlan } from './commercial-policy.ts';
import { PaymentServiceError } from './payment-service.ts';
import type { PaymentPage, PaymentPageRequest } from './payment-service.ts';

export type AddressResult = { status: 'ready'; url: string } | Refused;

interface OpenCheckout {
  id: string;
  priceId: string;
  // Null until Stripe has answered.
  sessionId: string | null;
}

// Stripe remembers the key of a request for a day at least. Later the same key could make a
// second page, so an unanswered request that is older gets a new one.
const KEY_IS_REMEMBERED_MS = 23 * 60 * 60 * 1000;
// Each round either ends or closes one page that cannot be used.
const MOST_ROUNDS = 4;
const NOT_ALLOWED = refused('not_allowed', 'Only the owner of this workspace, or somebody they chose for it, can manage payments.');
const WRONG_MODE = refused('wrong_mode', 'This workspace belongs to another payment setting (test or live). Nothing was bought.');
const NO_ANSWER = refused('payments_unavailable', 'The payment service did not answer. If you have just paid, do not pay again. Otherwise try again in a moment.');
const BEING_CONFIRMED = refused('payment_being_confirmed', 'Your payment is not confirmed yet. That usually takes a few minutes, and a day at most. Do not pay again meanwhile.');

// Two presses or two tabs lead to the same page. Choosing another plan first closes the page of
// the one before, so a workspace can never pay on both. Each round looks at the open checkout:
//   its page is open, for this plan      give its address
//   its page is open, for another plan   close it, and go round again
//   somebody has paid on it              ask Stripe; wait, or refuse a second plan
//   its time is over                     go round again, which makes a new one
export async function startCheckout(services: BillingServices, principal: BillingPrincipal, planKey: string): Promise<AddressResult> {
  const plan = findPlan(services.policy, planKey);
  const priceId = plan === null ? undefined : services.planPrices[plan.key]?.[0];
  if (plan === null || priceId === undefined) {
    return refused('unknown_plan', 'This plan cannot be bought at the moment.');
  }
  return refusingOutages(services, async (): Promise<AddressResult> => {
    const customer = await findOrCreateCustomer(services, principal);
    if (customer.status === 'refused') {
      return customer;
    }
    for (let round = 1; round <= MOST_ROUNDS; round += 1) {
      const wanted: NewCheckout = { id: services.ids.newId(), planKey: plan.key, priceId, now: services.clock.now() };
      const noted: NotedCheckout = await services.database.write((sql): Promise<NotedCheckout> => noteCheckout(sql, services, principal, wanted));
      if (noted.status === 'refused') {
        return noted;
      }
      const page = await findPage(services, principal.workspaceId, customer.id, noted.checkout);
      if (page?.state === 'open' && page.url !== null && noted.checkout.priceId === priceId) {
        return { status: 'ready', url: page.url };
      }
      if (page?.state === 'complete' && (await isBeingConfirmed(services, principal.workspaceId, page.subscriptionId))) {
        return BEING_CONFIRMED;
      }
      if (page?.state === 'open') {
        if (!(await closePage(services, page.id))) {
          continue; // The next round finds out what became of it.
        }
      }
      await closeCheckout(services, noted.checkout.id);
    }
    return NO_ANSWER;
  });
}

interface NewCheckout {
  id: string;
  planKey: string;
  priceId: string;
  now: Date;
}

type NotedCheckout = { status: 'noted'; checkout: OpenCheckout } | Refused;

// Finds the open checkout of this workspace, or writes a new one down before Stripe is asked.
async function noteCheckout(
  sql: SqlRunner, services: BillingServices, principal: BillingPrincipal, wanted: NewCheckout,
): Promise<NotedCheckout> {
  const { workspaceId, accountId } = principal;
  const { id, now } = wanted;
  if (!(await services.mayManageBilling(sql, principal))) {
    return NOT_ALLOWED;
  }
  await lockBillingAccount(sql, workspaceId, now);
  const alreadyThere = refuseSecondSubscription(await readSubscriptions(sql, workspaceId, services.payments.mode));
  if (alreadyThere !== null) {
    return alreadyThere;
  }
  // FOR UPDATE waits for a request that is noting its page at this moment. Without it that page
  // would be taken for unanswered here, while its address is given to somebody.
  const [open] = await sql.query<{ id: string; stripe_price_id: string; stripe_session_id: string | null; created_at: Date }>(
    "SELECT id, stripe_price_id, stripe_session_id, created_at FROM checkouts WHERE workspace_id = $1 AND state = 'open' FOR UPDATE",
    [workspaceId],
  );
  if (open !== undefined) {
    const isTooOld = now.getTime() - open.created_at.getTime() > KEY_IS_REMEMBERED_MS;
    // Nobody was ever given the address of an unanswered request, so nobody can pay on it.
    const isOfNoUse = open.stripe_session_id === null && (isTooOld || open.stripe_price_id !== wanted.priceId);
    if (!isOfNoUse) {
      return { status: 'noted', checkout: { id: open.id, priceId: open.stripe_price_id, sessionId: open.stripe_session_id } };
    }
    await sql.query("UPDATE checkouts SET state = 'closed' WHERE id = $1", [open.id]);
  }
  await sql.query(
    `INSERT INTO checkouts (workspace_id, id, plan_key, stripe_price_id, state, started_by, created_at)
     VALUES ($1, $2, $3, $4, 'open', $5, $6)`,
    [workspaceId, id, wanted.planKey, wanted.priceId, accountId, now],
  );
  return { status: 'noted', checkout: { id, priceId: wanted.priceId, sessionId: null } };
}

function refuseSecondSubscription(subscriptions: readonly KnownSubscription[]): Refused | null {
  const running = subscriptions.filter(({ status }) => isStillRunning(status));
  if (running.length === 0) {
    return null;
  }
  const isPaid = running.some(({ status }) => status === 'active' || status === 'trialing');
  return isPaid
    ? refused('already_subscribed', 'This workspace already has a plan. Change it under "Manage payments".')
    : refused('payment_problem', 'This workspace has a plan whose last payment did not go through. Put that right under "Manage payments".');
}

// The page of a checkout as it is now. Null when the checkout was closed by somebody else before
// its page was noted: its address must not be given to anybody then.
async function findPage(services: BillingServices, workspaceId: string, customerId: string, checkout: OpenCheckout): Promise<PaymentPage | null> {
  if (checkout.sessionId !== null) {
    return services.payments.readPaymentPage(checkout.sessionId);
  }
  const page = await openPage(services, { checkoutId: checkout.id, workspaceId, customerId, priceId: checkout.priceId });
  const noted = await services.database.write((sql) => sql.query(
    "UPDATE checkouts SET stripe_session_id = $2 WHERE id = $1 AND state = 'open' RETURNING id",
    [checkout.id, page.id],
  ));
  return noted.length === 0 ? null : page;
}

// Stripe answers a key as it did the first time, also when that was an error. So after any failure
// the key is given up. A page that was made all the same is no danger: nobody knows its address.
async function openPage(services: BillingServices, request: PaymentPageRequest): Promise<PaymentPage> {
  try {
    return await services.payments.openPaymentPage(request);
  } catch (error) {
    // Another request with the same key may have had its answer. Then its page stays.
    await services.database.write((sql) => sql.query(
      "UPDATE checkouts SET state = 'closed' WHERE id = $1 AND stripe_session_id IS NULL",
      [request.checkoutId],
    ));
    throw error;
  }
}

// False when it was no longer open: somebody paid on it at this moment, or its time was over.
async function closePage(services: BillingServices, pageId: string): Promise<boolean> {
  try {
    await services.payments.closePaymentPage(pageId);
    return true;
  } catch (error) {
    if (error instanceof PaymentServiceError && error.code === 'refused') {
      services.reportProblem(error.message);
      return false;
    }
    throw error;
  }
}

async function closeCheckout(services: BillingServices, checkoutId: string): Promise<void> {
  await services.database.write((sql) => sql.query("UPDATE checkouts SET state = 'closed' WHERE id = $1", [checkoutId]));
}

// Somebody has filled in the page. Until Stripe says what became of that, no second page may
// open, or the workspace could pay twice. A subscription that runs is refused in the next round.
async function isBeingConfirmed(services: BillingServices, workspaceId: string, subscriptionId: string | null): Promise<boolean> {
  await askStripe(services, workspaceId);
  const [bought] = await services.database.readSnapshot((sql) => sql.query<{ status: string }>(
    'SELECT status FROM subscriptions WHERE workspace_id = $1 AND stripe_subscription_id = $2',
    [workspaceId, subscriptionId],
  ));
  return bought === undefined || bought.status === 'incomplete';
}

type CustomerResult = { status: 'found'; id: string } | Refused;

async function findOrCreateCustomer(services: BillingServices, principal: BillingPrincipal): Promise<CustomerResult> {
  const { workspaceId } = principal;
  const known = await services.database.write(async (sql) => {
    if (!(await services.mayManageBilling(sql, principal))) {
      return NOT_ALLOWED;
    }
    return customerOf(services, (await lockBillingAccount(sql, workspaceId, services.clock.now())).customer);
  });
  if (known !== null) {
    return known;
  }
  const createdId = await services.payments.createCustomer(workspaceId);
  return services.database.write(async (sql) => {
    // If another request was faster, its customer stays, and ours is never used.
    await sql.query(
      'UPDATE billing_accounts SET stripe_customer_id = $2, stripe_mode = $3 WHERE workspace_id = $1 AND stripe_customer_id IS NULL',
      [workspaceId, createdId, services.payments.mode],
    );
    const account = await lockBillingAccount(sql, workspaceId, services.clock.now());
    return customerOf(services, account.customer) ?? { status: 'found', id: createdId };
  });
}

function customerOf(services: BillingServices, customer: { id: string; mode: string } | null): CustomerResult | null {
  if (customer === null) {
    return null;
  }
  return customer.mode === services.payments.mode ? { status: 'found', id: customer.id } : WRONG_MODE;
}

// The address of the portal, where invoices, the card, another plan and cancelling are.
export async function openPortal(services: BillingServices, principal: BillingPrincipal): Promise<AddressResult> {
  const customer = await services.database.write(async (sql): Promise<CustomerResult> => {
    if (!(await services.mayManageBilling(sql, principal))) {
      return NOT_ALLOWED;
    }
    const account = await readBillingAccount(sql, principal.workspaceId);
    return customerOf(services, account?.customer ?? null) ?? refused('no_customer', 'Nothing was ever paid for this workspace.');
  });
  if (customer.status === 'refused') {
    return customer;
  }
  return refusingOutages(services, async () => ({ status: 'ready', url: await services.payments.openPortal(customer.id) }));
}

async function refusingOutages(services: BillingServices, work: () => Promise<AddressResult>): Promise<AddressResult> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof PaymentServiceError) {
      services.reportProblem(error.message);
      return NO_ANSWER;
    }
    throw error;
  }
}
