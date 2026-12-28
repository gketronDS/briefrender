// Reads the settings for payments. Their values are private: no message repeats one.
import type { CommercialPolicy, PlanKey } from './commercial-policy.ts';
import type { PlanPrices } from './billing-services.ts';
import type { PaymentMode } from './payment-service.ts';

export interface StripeSettings {
  secretKey: string;
  mode: PaymentMode;
  // More than one while a secret is being replaced.
  webhookSecrets: string[];
  planPrices: PlanPrices;
}

export type SettingsResult =
  | { status: 'ready'; settings: StripeSettings }
  // None of them is set. Everything else works; plans cannot be bought.
  | { status: 'off' }
  | { status: 'problem'; message: string };

const KEY = 'BRIEFRENDER_STRIPE_SECRET_KEY';
const WEBHOOK_SECRETS = 'BRIEFRENDER_STRIPE_WEBHOOK_SECRETS';
const PRICE_SETTINGS: Record<PlanKey, string> = {
  individual: 'BRIEFRENDER_STRIPE_PRICE_INDIVIDUAL',
  frequent_creator: 'BRIEFRENDER_STRIPE_PRICE_FREQUENT_CREATOR',
  team: 'BRIEFRENDER_STRIPE_PRICE_TEAM',
};
// 'sk' is a full key. 'rk' is one that Stripe limits to what it was made for, which is safer.
const KEY_SHAPE = /^(?:sk|rk)_(test|live)_\w+$/;

export function readStripeSettings(env: Record<string, string | undefined>, policy: CommercialPolicy): SettingsResult {
  const read = (name: string): string => env[name]?.trim() ?? '';
  const secretKey = read(KEY);
  const webhookSecrets = read(WEBHOOK_SECRETS).split(',').map((secret) => secret.trim()).filter((secret) => secret !== '');
  const prices = Object.entries(PRICE_SETTINGS).map(([planKey, name]) => ({ planKey, name, priceId: read(name) })).filter(({ priceId }) => priceId !== '');
  if (secretKey === '' && webhookSecrets.length === 0 && prices.length === 0) {
    return { status: 'off' };
  }
  const mode = KEY_SHAPE.exec(secretKey)?.[1];
  if (mode !== 'test' && mode !== 'live') {
    return problem(`${KEY} must be a secret key from Stripe. It starts with sk_test_ or rk_test_.`);
  }
  if (mode === 'live' && policy.isPlaceholder) {
    return problem(`${KEY} is a live key, and the plans in commercial-policy.ts are still placeholders. Use a test key until they are decided.`);
  }
  // Without it no message of Stripe's can be trusted, so a payment would stay unnoticed.
  if (webhookSecrets.length === 0 || webhookSecrets.some((secret) => !secret.startsWith('whsec_'))) {
    return problem(`${WEBHOOK_SECRETS} must hold the signing secret of the webhook. It starts with whsec_. Two are separated by a comma.`);
  }
  const wrongPrice = prices.find(({ priceId }) => !priceId.startsWith('price_'));
  if (wrongPrice !== undefined) {
    return problem(`${wrongPrice.name} must be the id of a price. It starts with price_.`);
  }
  if (new Set(prices.map(({ priceId }) => priceId)).size < prices.length) {
    return problem('Two plans have the same Stripe price, so a payment could not tell them apart.');
  }
  return { status: 'ready', settings: { secretKey, mode, webhookSecrets, planPrices: Object.fromEntries(prices.map(({ planKey, priceId }) => [planKey, priceId])) } };
}

function problem(message: string): SettingsResult {
  return { status: 'problem', message };
}
