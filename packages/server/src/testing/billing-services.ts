// Billing as the tests use it: a real database, a pretend Stripe, and a time the test chooses.
import { randomUUID } from 'node:crypto';
import type { BillingPrincipal, BillingServices } from '../billing/billing-services.ts';
import { openStripePayments } from '../billing/stripe-payments.ts';
import type { CommercialPolicy } from '../billing/commercial-policy.ts';
import type { Database } from '../db/database.ts';
import type { PretendStripe } from './pretend-stripe.ts';

// Its own numbers, so that a change of the real ones breaks no test.
export const TEST_POLICY: CommercialPolicy = {
  version: 'test-1',
  isPlaceholder: true,
  plans: [
    { key: 'individual', name: 'Individual', videosPerPeriod: 2 },
    { key: 'team', name: 'Team', videosPerPeriod: 5 },
  ],
  graceDays: 7,
};
export const PLAN_PRICES = { individual: ['price_individual'], team: ['price_team', 'price_team_earlier'] };

export interface TestBilling {
  services: BillingServices;
  problems: string[];
  setNow(now: Date): void;
}

export function createTestBilling(database: Database, stripe: PretendStripe, start: Date): TestBilling {
  let now = start;
  const problems: string[] = [];
  const services: BillingServices = {
    database,
    clock: { now: () => now },
    ids: { newId: randomUUID },
    payments: openStripePayments({ secretKey: 'sk_test_notreal', mode: 'test', returnUrl: 'https://app.example/billing', server: stripe.server }),
    policy: TEST_POLICY,
    planPrices: PLAN_PRICES,
    mayManageBilling: async (_sql, { actor }) => actor === 'owner',
    reportProblem: (message) => { problems.push(message); },
  };
  return { services, problems, setNow(next) { now = next; } };
}

export async function createWorkspace(database: Database, accountId: string = randomUUID()): Promise<BillingPrincipal> {
  const workspaceId = randomUUID();
  await database.write((sql) => sql.query('INSERT INTO workspaces (id, name, created_at) VALUES ($1, $2, now())', [workspaceId, 'Test']));
  return { workspaceId, accountId, actor: 'owner' };
}
