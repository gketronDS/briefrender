import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMMERCIAL_POLICY } from './commercial-policy.ts';
import { readStripeSettings } from './stripe-settings.ts';

const POLICY = { ...COMMERCIAL_POLICY, isPlaceholder: true };
const GOOD = {
  BRIEFRENDER_STRIPE_SECRET_KEY: 'sk_test_notreal',
  BRIEFRENDER_STRIPE_WEBHOOK_SECRETS: 'whsec_notreal1, whsec_notreal2',
  BRIEFRENDER_STRIPE_PRICE_TEAM: 'price_team, price_earlier',
};

test('without any setting payments are off', () => {
  assert.deepEqual(readStripeSettings({ BRIEFRENDER_STRIPE_SECRET_KEY: ' ' }, POLICY), { status: 'off' });
});

test('reads a test key, two secrets, and a price with an earlier one', () => {
  assert.deepEqual(readStripeSettings(GOOD, POLICY), {
    status: 'ready',
    settings: { secretKey: 'sk_test_notreal', mode: 'test', webhookSecrets: ['whsec_notreal1', 'whsec_notreal2'], planPrices: { team: ['price_team', 'price_earlier'] } },
  });
});

test('refuses a live key as long as the plans are placeholders', () => {
  const live = { ...GOOD, BRIEFRENDER_STRIPE_SECRET_KEY: 'sk_live_notreal' };
  assert.equal(readStripeSettings(live, POLICY).status, 'problem');
  assert.equal(readStripeSettings(live, { ...POLICY, isPlaceholder: false }).status, 'ready');
});

test('refuses settings that cannot work, and never repeats a value', () => {
  const wrong = [
    { BRIEFRENDER_STRIPE_SECRET_KEY: 'pk_test_private' },
    { BRIEFRENDER_STRIPE_SECRET_KEY: '' },
    { BRIEFRENDER_STRIPE_WEBHOOK_SECRETS: '' },
    { BRIEFRENDER_STRIPE_WEBHOOK_SECRETS: 'whsec_notreal,private' },
    { BRIEFRENDER_STRIPE_PRICE_TEAM: 'prod_private' },
    { BRIEFRENDER_STRIPE_PRICE_INDIVIDUAL: 'price_team' },
  ];
  for (const change of wrong) {
    const result = readStripeSettings({ ...GOOD, ...change }, POLICY);
    assert.ok(result.status === 'problem', JSON.stringify(change));
    assert.doesNotMatch(result.message, /private|notreal|price_team/);
  }
});
