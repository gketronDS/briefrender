// What billing needs from the company that takes the payments. stripe-payments.ts is the real one.
// It knows Stripe's words; the rest of this folder knows only what is in this file.

export type PaymentMode = 'test' | 'live';

// A subscription as it is now, not as some message said it was.
export interface PaidSubscription {
  id: string;
  // Stripe's word: 'active', 'past_due', 'canceled' and so on. See entitlement.ts.
  status: string;
  // Null when it has not exactly one price, which none of our payment pages can make.
  priceId: string | null;
  periodStart: Date;
  periodEnd: Date;
  // When it stops, if it will not be renewed.
  endsAt: Date | null;
}

export interface PaymentPage {
  id: string;
  // 'open': somebody can still pay on it. 'complete': somebody did, or has yet to be charged.
  state: 'open' | 'complete' | 'expired';
  // Only an open one has an address. Whoever has it can use it, so it is never written to a log.
  url: string | null;
  // What was bought on it. Null until somebody has paid or tried to.
  subscriptionId: string | null;
}

export interface PaymentPageRequest {
  // Also the key of the request: the same id always leads to the same page.
  checkoutId: string;
  workspaceId: string;
  customerId: string;
  priceId: string;
}

export interface PlanPrice {
  // In the smallest unit of the currency, such as cents. Null when the price has no single amount.
  amount: number | null;
  currency: string;
  // 'month' or 'year', and how many of them.
  interval: string;
  intervalCount: number;
}

// Every method may throw a PaymentServiceError. None is called inside a database transaction.
export interface PaymentService {
  mode: PaymentMode;
  // Asking again for the same workspace gives the same customer, for a day at least.
  createCustomer(workspaceId: string): Promise<string>;
  openPaymentPage(request: PaymentPageRequest): Promise<PaymentPage>;
  readPaymentPage(id: string): Promise<PaymentPage>;
  // After this nobody can pay on it. Throws 'refused' when it is no longer open.
  closePaymentPage(id: string): Promise<void>;
  // The address where a customer sees invoices, changes the card and cancels.
  openPortal(customerId: string): Promise<string>;
  // All of them, also the ones that have ended.
  listSubscriptions(customerId: string): Promise<PaidSubscription[]>;
  readPrice(priceId: string): Promise<PlanPrice>;
}

// 'no_answer': it may have been carried out all the same. 'refused': it was not.
export type PaymentServiceErrorCode = 'no_answer' | 'refused';

export class PaymentServiceError extends Error {
  readonly code: PaymentServiceErrorCode;

  constructor(code: PaymentServiceErrorCode, message: string) {
    super(message);
    this.name = 'PaymentServiceError';
    this.code = code;
  }
}
