import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ZERO_USAGE, GatewayError } from './model-gateway.ts';
import { PRICE_TABLE, costUsd, priceFor } from './model-prices.ts';

test('the table holds the 18 Dec prices', () => {
  assert.equal(PRICE_TABLE.readOn, '2026-12-18');
  assert.equal(PRICE_TABLE.batchDiscount, 0.5);
  assert.deepEqual(PRICE_TABLE.models, {
    'claude-opus-4-8': { inputPerMillionUsd: 5, outputPerMillionUsd: 25, cacheReadMultiplier: 0.1 },
    'claude-opus-5-5': { inputPerMillionUsd: 4, outputPerMillionUsd: 20, cacheReadMultiplier: 0.05 },
    'claude-sonnet-5-5': { inputPerMillionUsd: 2, outputPerMillionUsd: 10, cacheReadMultiplier: 0.05 },
    'claude-haiku-5-5': { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.5, cacheReadMultiplier: 0.1 },
  });
});

test('an unknown model is unknown_model', () => {
  assert.throws(
    () => priceFor('claude-nonexistent', PRICE_TABLE),
    (error) => error instanceof GatewayError && error.code === 'unknown_model',
  );
  // Names that exist on every object must not count as models.
  assert.throws(
    () => priceFor('constructor'),
    (error) => error instanceof GatewayError && error.code === 'unknown_model',
  );
});

test('1,000,000 input and 100,000 output tokens on claude-sonnet-5-5 cost $3.00', () => {
  const usage = { ...ZERO_USAGE, inputTokens: 1_000_000, outputTokens: 100_000 };
  // (1e6 * 2 + 1e5 * 10) / 1e6 is exactly 3 in floating point.
  assert.equal(costUsd('claude-sonnet-5-5', usage), 3);
});

test('1,000,000 cache-read tokens cost $0.10 on claude-sonnet-5-5 and $0.01 on claude-haiku-5-5', () => {
  const usage = { ...ZERO_USAGE, cacheReadTokens: 1_000_000 };
  // Multiplying by 0.05 or 0.1 is not exact in floating point, so compare with a tolerance.
  assert.ok(Math.abs(costUsd('claude-sonnet-5-5', usage) - 0.1) < 1e-12);
  assert.ok(Math.abs(costUsd('claude-haiku-5-5', usage) - 0.01) < 1e-12);
});

test('cache-write tokens are charged at the write multiplier', () => {
  const usage = { ...ZERO_USAGE, cacheWriteTokens: 1_000_000 };
  assert.ok(Math.abs(costUsd('claude-sonnet-5-5', usage) - 2.5) < 1e-12);
});
