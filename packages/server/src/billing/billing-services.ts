// What every step of billing is given, and the answers it can give.
import type { Database, SqlRunner } from '../db/database.ts';
import type { Clock, IdSource, Principal } from '../ports.ts';
import type { CommercialPolicy, PlanKey } from './commercial-policy.ts';
import type { PaymentMode, PaymentService } from './payment-service.ts';

// Who asks. The one free video belongs to the person, so `accountId` stays the same when their
// email address, their workspace or the sign-in service changes.
export interface BillingPrincipal extends Principal {
  accountId: string;
}

// Which prices at Stripe belong to which plan. The first is for sale. The others were sold
// earlier: whoever still pays one of them keeps the plan. A plan without any is not for sale.
export type PlanPrices = Readonly<Partial<Record<PlanKey, readonly string[]>>>;

export interface BillingServices {
  database: Database;
  clock: Clock;
  ids: IdSource;
  payments: PaymentService;
  policy: CommercialPolicy;
  planPrices: PlanPrices;
  // Asked inside the transaction that relies on the answer, as it is at that moment.
  mayManageBilling(sql: SqlRunner, principal: BillingPrincipal): Promise<boolean>;
  // For whoever runs Briefrender, such as a line in the log. Holds nothing about a customer.
  reportProblem(message: string): void;
}

export type BillingRefusalCode =
  | 'not_allowed'
  | 'unknown_plan'
  | 'already_subscribed'
  | 'payment_being_confirmed'
  | 'payment_problem'
  | 'plan_not_recognised'
  | 'plan_needed'
  | 'plan_limit_reached'
  | 'free_video_in_progress'
  | 'free_video_used'
  | 'no_customer'
  | 'wrong_mode'
  | 'payments_unavailable';

export interface BillingRefusal {
  code: BillingRefusalCode;
  // One sentence for the page.
  message: string;
}

export interface Refused {
  status: 'refused';
  refusal: BillingRefusal;
}

export function refused(code: BillingRefusalCode, message: string): Refused {
  return { status: 'refused', refusal: { code, message } };
}

export function planKeyOfPrice(planPrices: PlanPrices, priceId: string | null): PlanKey | null {
  const entry = Object.entries(planPrices).find(([, prices]) => prices.some((price) => price === priceId));
  return entry === undefined ? null : (entry[0] as PlanKey);
}

export interface BillingAccount {
  // Null until somebody sets out to pay.
  customer: { id: string; mode: PaymentMode } | null;
  // Null as long as Stripe was never asked about this workspace.
  answeredAt: Date | null;
}
