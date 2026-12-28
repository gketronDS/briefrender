// What the page shows about payments. Everything here is read from our own tables, except the
// prices: those come from Stripe, so that the page cannot show another amount than is charged.
import { countPlanVideos, readSubscriptions } from './billing-rows.ts';
import type { BillingPrincipal, BillingServices } from './billing-services.ts';
import type { PlanKey } from './commercial-policy.ts';
import { entitlementOf } from './entitlement.ts';
import type { Entitlement } from './entitlement.ts';
import type { PlanPrice } from './payment-service.ts';
import { readFreeVideo } from './video-funding.ts';

export interface PlanInUse {
  key: PlanKey;
  name: string;
  videosPerPeriod: number;
  videosUsed: number;
  // Videos can be made until then. When it renews, that date moves on.
  validUntil: Date;
  renews: boolean;
  isPaymentLate: boolean;
}

export interface BillingView {
  state: Entitlement['kind'];
  plan: PlanInUse | null;
  // Of the person who asks, not of the workspace.
  freeVideo: 'available' | 'reserved' | 'completed';
}

export async function readBilling(services: BillingServices, principal: BillingPrincipal): Promise<BillingView> {
  return services.database.readSnapshot(async (sql) => {
    const freeVideo = await readFreeVideo(sql, principal.accountId);
    const entitlement = entitlementOf(await readSubscriptions(sql, principal.workspaceId, services.payments.mode), services.policy, services.clock.now());
    if (entitlement.kind !== 'plan') {
      return { state: entitlement.kind, plan: null, freeVideo };
    }
    const { plan, countedFrom, validUntil, renews, isPaymentLate } = entitlement;
    const videosUsed = await countPlanVideos(sql, principal.workspaceId, countedFrom);
    return { state: 'plan', plan: { ...plan, videosUsed, validUntil, renews, isPaymentLate }, freeVideo };
  });
}

export interface PlanForSale {
  key: PlanKey;
  name: string;
  videosPerPeriod: number;
  price: PlanPrice;
}

// Throws a PaymentServiceError when Stripe does not give a price. A page without it must not
// offer the plan.
export async function listPlansForSale(services: BillingServices): Promise<PlanForSale[]> {
  const forSale = services.policy.plans.flatMap((plan) => {
    const priceId = services.planPrices[plan.key]?.[0];
    return priceId === undefined ? [] : [{ plan, priceId }];
  });
  return Promise.all(forSale.map(async ({ plan, priceId }) => ({ ...plan, price: await services.payments.readPrice(priceId) })));
}
