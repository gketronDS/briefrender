// A small HTTP server that answers as Stripe does, for the few requests that Briefrender makes.
// It takes no money and knows only what a test tells it. It was written from Stripe's own
// documentation and types, so it can be wrong where those were misread.
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface PretendSubscription {
  id: string;
  customer: string;
  status: string;
  price: string;
  periodStart: Date;
  periodEnd: Date;
  cancelAtPeriodEnd?: boolean;
  cancelAt?: Date;
  // A second thing in the same subscription, which none of our pages makes.
  secondPrice?: string;
}

interface PretendPage {
  id: string;
  customer: string;
  price: string;
  status: 'open' | 'complete' | 'expired';
  subscription: string | null;
}

interface Answer {
  status: number;
  body: object;
}

export interface PretendStripe {
  server: { host: string; port: number };
  // 'POST /v1/checkout/sessions' and so on, in the order they came.
  requests: string[];
  pages: Map<string, PretendPage>;
  subscriptions: Map<string, PretendSubscription>;
  // Somebody fills in the page and pays.
  pay(pageId: string, subscription: Omit<PretendSubscription, 'customer' | 'price'>): void;
  // Runs once, after the next request was carried out and before it is answered.
  beforeNextAnswer(work: (response: ServerResponse) => void | Promise<void>): void;
  // The next request that makes something is not carried out. Stripe remembers that under its key.
  failNext(status: number): void;
  close(): Promise<void>;
}

const PRICE_AMOUNT = 1900;
const seconds = (date: Date): number => Math.floor(date.getTime() / 1000);

export async function startPretendStripe(): Promise<PretendStripe> {
  const requests: string[] = [];
  const pages = new Map<string, PretendPage>();
  const subscriptions = new Map<string, PretendSubscription>();
  // What each key was answered, as Stripe remembers it.
  const answered = new Map<string, { form: string; answer: Answer }>();
  let beforeAnswer: ((response: ServerResponse) => void | Promise<void>) | null = null;
  let failure: number | null = null;
  let made = 0;

  function carryOut(method: string, path: string, form: URLSearchParams): Answer {
    if (method === 'POST' && path === '/v1/customers') {
      made += 1;
      return { status: 200, body: { id: `cus_${made}`, object: 'customer' } };
    }
    if (method === 'POST' && path === '/v1/checkout/sessions') {
      if (form.get('mode') !== 'subscription') {
        return refusal(400, 'parameter_invalid');
      }
      const price = form.get('line_items[0][price]') ?? '';
      if (!price.startsWith('price_')) {
        return refusal(400, 'resource_missing');
      }
      made += 1;
      const page: PretendPage = { id: `cs_${made}`, customer: form.get('customer') ?? '', price, status: 'open', subscription: null };
      pages.set(page.id, page);
      return { status: 200, body: describePage(page) };
    }
    if (method === 'POST' && path === '/v1/billing_portal/sessions') {
      return { status: 200, body: { object: 'billing_portal.session', url: `https://billing.example/${form.get('customer')}` } };
    }
    return aboutOne(method, path);
  }

  function aboutOne(method: string, path: string): Answer {
    const [, pageId, isExpiring] = /^\/v1\/checkout\/sessions\/(\w+)(\/expire)?$/.exec(path) ?? [];
    const page = pages.get(pageId);
    if (page !== undefined && (isExpiring !== undefined) === (method === 'POST')) {
      if (isExpiring !== undefined && page.status !== 'open') {
        return refusal(400, 'checkout_session_not_open');
      }
      page.status = isExpiring === undefined ? page.status : 'expired';
      return { status: 200, body: describePage(page) };
    }
    const [, priceId] = /^\/v1\/prices\/(\w+)$/.exec(path) ?? [];
    if (method === 'GET' && priceId !== undefined) {
      return { status: 200, body: { id: priceId, object: 'price', currency: 'usd', unit_amount: PRICE_AMOUNT, recurring: { interval: 'month', interval_count: 1 } } };
    }
    return refusal(404, 'resource_missing');
  }

  // Two at a time, so that a customer with more needs a second page.
  function listSubscriptions(query: URLSearchParams): Answer {
    const all = [...subscriptions.values()].filter(({ customer }) => customer === query.get('customer'));
    const wanted = query.get('status') === 'all' ? all : all.filter(({ status }) => status !== 'canceled');
    const start = wanted.findIndex(({ id }) => id === query.get('starting_after')) + 1;
    const data = wanted.slice(start, start + 2).map(describeSubscription);
    return { status: 200, body: { object: 'list', url: '/v1/subscriptions', has_more: start + 2 < wanted.length, data } };
  }

  async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://pretend');
    const method = request.method ?? 'GET';
    requests.push(`${method} ${pathname}`);
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk as Buffer);
    }
    const form = Buffer.concat(chunks).toString('utf8');
    const key = request.headers['idempotency-key'];
    const earlier = typeof key === 'string' ? answered.get(key) : undefined;
    let result: Answer;
    if (earlier !== undefined) {
      result = earlier.form === form ? earlier.answer : refusal(400, 'idempotency_error');
    } else if (failure !== null && method === 'POST') {
      result = refusal(failure, 'api_error');
      failure = null;
      if (typeof key === 'string') {
        answered.set(key, { form, answer: result });
      }
    } else {
      result = method === 'GET' && pathname === '/v1/subscriptions' ? listSubscriptions(searchParams) : carryOut(method, pathname, new URLSearchParams(form));
      if (typeof key === 'string') {
        answered.set(key, { form, answer: result });
      }
    }
    const before = beforeAnswer;
    beforeAnswer = null;
    await before?.(response);
    if (!response.destroyed && !response.headersSent) {
      response.writeHead(result.status, { 'content-type': 'application/json' }).end(JSON.stringify(result.body));
    }
  }

  const server = createServer((request, response) => {
    answer(request, response).catch(() => response.destroy());
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    server: { host: '127.0.0.1', port: (server.address() as AddressInfo).port },
    requests,
    pages,
    subscriptions,
    pay(pageId, subscription) {
      const page = pages.get(pageId);
      if (page?.status !== 'open') {
        throw new Error('nobody can pay on this page');
      }
      page.status = 'complete';
      page.subscription = subscription.id;
      subscriptions.set(subscription.id, { ...subscription, customer: page.customer, price: page.price });
    },
    beforeNextAnswer(work) { beforeAnswer = work; },
    failNext(status) { failure = status; },
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

function describePage({ id, status, subscription }: PretendPage): object {
  return { id, object: 'checkout.session', status, subscription, url: status === 'open' ? `https://checkout.example/${id}` : null };
}

function describeSubscription({ id, customer, status, price, periodStart, periodEnd, cancelAtPeriodEnd, cancelAt, secondPrice }: PretendSubscription): object {
  const item = { id: `si_${id}`, price: { id: price }, current_period_start: seconds(periodStart), current_period_end: seconds(periodEnd) };
  return {
    id, object: 'subscription', customer, status, items: { object: 'list', data: secondPrice === undefined ? [item] : [item, { ...item, price: { id: secondPrice } }] },
    cancel_at_period_end: cancelAtPeriodEnd ?? false, cancel_at: cancelAt === undefined ? null : seconds(cancelAt), ended_at: status === 'canceled' ? seconds(periodEnd) : null,
  };
}

// Stripe's own sentence repeats what was sent. This one does too, so a test can look for it.
function refusal(status: number, code: string): Answer {
  return { status, body: { error: { type: 'invalid_request_error', code, message: 'No such thing: private-detail' } } };
}
