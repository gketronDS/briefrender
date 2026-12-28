// The only file that talks to Stripe. It turns Stripe's words into those of payment-service.ts.
import Stripe from 'stripe';
import { PaymentServiceError } from './payment-service.ts';
import type { PaidSubscription, PaymentMode, PaymentPage, PaymentService, PlanPrice } from './payment-service.ts';

export interface StripeOptions {
  secretKey: string;
  mode: PaymentMode;
  // Where Stripe sends people back to, with nothing secret in it. Coming back proves nothing.
  returnUrl: string;
  // Tests answer in Stripe's place, on this computer.
  server?: { host: string; port: number };
}

const ANSWER_LIMIT_MS = 20_000;
// The library sends a request again when no answer came, with the same key, so that Stripe
// carries it out once. Where we give no key it makes one up.
const TRIES_AGAIN = 2;
const PAGE_SIZE = 100;

export function openStripePayments({ secretKey, mode, returnUrl, server }: StripeOptions): PaymentService {
  const stripe = new Stripe(secretKey, {
    timeout: ANSWER_LIMIT_MS,
    maxNetworkRetries: TRIES_AGAIN,
    telemetry: false,
    ...(server && { host: server.host, port: server.port, protocol: 'http' as const }),
  });
  const addressAfter = (outcome: string): string => {
    const address = new URL(returnUrl);
    address.searchParams.set('checkout', outcome);
    return address.href;
  };
  return {
    mode,
    createCustomer: (workspaceId) => translatingErrors(async () => {
      const customer = await stripe.customers.create({ metadata: { workspace_id: workspaceId } });
      return customer.id;
    }),
    openPaymentPage: ({ checkoutId, workspaceId, customerId, priceId }) => translatingErrors(async () => {
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: customerId,
        client_reference_id: workspaceId,
        line_items: [{ price: priceId, quantity: 1 }],
        subscription_data: { metadata: { workspace_id: workspaceId } },
        success_url: addressAfter('done'),
        cancel_url: addressAfter('left'),
      }, { idempotencyKey: `checkout-${checkoutId}` });
      return paymentPageOf(session);
    }),
    readPaymentPage: (id) => translatingErrors(async () => paymentPageOf(await stripe.checkout.sessions.retrieve(id))),
    closePaymentPage: (id) => translatingErrors(async () => {
      await stripe.checkout.sessions.expire(id);
    }),
    openPortal: (customerId) => translatingErrors(async () => {
      const session = await stripe.billingPortal.sessions.create({ customer: customerId, return_url: returnUrl });
      return session.url;
    }),
    listSubscriptions: (customerId) => translatingErrors(async () => {
      const subscriptions: PaidSubscription[] = [];
      // 'all' because one that was cancelled is otherwise left out. The loop fetches every page.
      for await (const subscription of stripe.subscriptions.list({ customer: customerId, status: 'all', limit: PAGE_SIZE })) {
        subscriptions.push(subscriptionOf(subscription));
      }
      return subscriptions;
    }),
    readPrice: (priceId) => translatingErrors(async () => priceOf(await stripe.prices.retrieve(priceId))),
  };
}

function paymentPageOf(session: Stripe.Checkout.Session): PaymentPage {
  const { id, status, url } = session;
  const { subscription } = session;
  const subscriptionId = typeof subscription === 'string' ? subscription : (subscription?.id ?? null);
  if (status === 'open') {
    return { id, state: 'open', url, subscriptionId };
  }
  if (status === 'complete') {
    return { id, state: 'complete', url: null, subscriptionId };
  }
  if (status === 'expired') {
    return { id, state: 'expired', url: null, subscriptionId };
  }
  throw new PaymentServiceError('no_answer', 'Stripe described a payment page in a way this version does not know.');
}

function subscriptionOf(subscription: Stripe.Subscription): PaidSubscription {
  const items = subscription.items.data;
  if (items.length === 0) {
    throw new PaymentServiceError('no_answer', 'Stripe described a subscription without anything in it.');
  }
  // Stripe keeps the paid period with each item. Our payment pages make one item.
  const [item] = items;
  const endsAt = subscription.ended_at ?? subscription.cancel_at ?? (subscription.cancel_at_period_end ? item.current_period_end : null);
  return {
    id: subscription.id,
    status: subscription.status,
    priceId: items.length === 1 ? item.price.id : null,
    periodStart: dateOf(item.current_period_start),
    periodEnd: dateOf(item.current_period_end),
    endsAt: endsAt === null ? null : dateOf(endsAt),
  };
}

function priceOf(price: Stripe.Price): PlanPrice {
  if (price.recurring === null) {
    throw new PaymentServiceError('refused', 'A plan is linked to a price that is paid only once.');
  }
  return { amount: price.unit_amount, currency: price.currency, interval: price.recurring.interval, intervalCount: price.recurring.interval_count };
}

function dateOf(secondsSince1970: number): Date {
  return new Date(secondsSince1970 * 1000);
}

// Stripe's own message can repeat what was sent, and part of the key. Only its short code is
// passed on, and the original is not attached, because Node prints a `cause`.
async function translatingErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof Stripe.errors.StripeError)) {
      throw error;
    }
    const status = error.statusCode ?? 0;
    // 409: the same request is still being carried out. 429: too many at once. 5xx: unknown.
    const wasRefused = status >= 400 && status < 500 && status !== 409 && status !== 429;
    const code = error.code ?? error.type;
    throw wasRefused
      ? new PaymentServiceError('refused', `Stripe refused a request (${status}, ${code}).`)
      : new PaymentServiceError('no_answer', `Stripe did not carry out a request, or did not say so (${code}).`);
  }
}
