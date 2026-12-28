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
  const readList = (name: string): string[] => read(name).split(',').map((value) => value.trim()).filter((value) => value !== '');
  const webhookSecrets = readList(WEBHOOK_SECRETS);
  const plans = Object.entries(PRICE_SETTINGS)
    .map(([planKey, name]) => ({ planKey, name, prices: readList(name) }))
    .filter(({ prices }) => prices.length > 0);
  if (secretKey === '' && webhookSecrets.length === 0 && plans.length === 0) {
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
  const wrongPrice = plans.find(({ prices }) => prices.some((price) => !price.startsWith('price_')));
  if (wrongPrice !== undefined) {
    return problem(`${wrongPrice.name} must be the id of a price. It starts with price_. Earlier prices follow after a comma.`);
  }
  const allPrices = plans.flatMap(({ prices }) => prices);
  if (new Set(allPrices).size < allPrices.length) {
    return problem('The same Stripe price is named twice, so a payment could not tell which plan it is for.');
  }
  return { status: 'ready', settings: { secretKey, mode, webhookSecrets, planPrices: Object.fromEntries(plans.map(({ planKey, prices }) => [planKey, prices])) } };
}

function problem(message: string): SettingsResult {
  return { status: 'problem', message };
}
