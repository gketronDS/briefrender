// The only place model prices are written down. Every cost shown to a person
// or compared with a budget comes from this table.

import { GatewayError, type TokenUsage } from './model-gateway.ts';

export interface ModelPrice {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
  // A cache read costs this fraction of the normal input price.
  cacheReadMultiplier: number;
}

export interface PriceTable {
  source: string;
  readOn: string;
  batchDiscount: number; // 0.5, unused in step 2 (plan runs are interactive)
  // 5-minute cache write. Not part of the 18 Dec list; unused in step 2 (no
  // cache breakpoints are sent); verify before first use.
  cacheWriteMultiplier: number;
  models: Readonly<Record<string, ModelPrice>>;
}

export const PRICE_TABLE: PriceTable = {
  source: 'Anthropic documentation (pricing), read 2026-12-18',
  readOn: '2026-12-18',
  batchDiscount: 0.5,
  cacheWriteMultiplier: 1.25,
  models: {
    'claude-opus-4-8': { inputPerMillionUsd: 5, outputPerMillionUsd: 25, cacheReadMultiplier: 0.1 },
    'claude-opus-5-5': { inputPerMillionUsd: 4, outputPerMillionUsd: 20, cacheReadMultiplier: 0.05 },
    'claude-sonnet-5-5': { inputPerMillionUsd: 2, outputPerMillionUsd: 10, cacheReadMultiplier: 0.05 },
    'claude-haiku-5-5': { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.5, cacheReadMultiplier: 0.1 },
  },
};

export function priceFor(model: string, table: PriceTable = PRICE_TABLE): ModelPrice {
  // `Object.hasOwn` so that a name like "constructor" is not found on the prototype.
  const price = Object.hasOwn(table.models, model) ? table.models[model] : undefined;
  if (price === undefined) {
    throw new GatewayError(
      'unknown_model',
      `There is no price for the model "${model}", so its cost cannot be checked. Add it to model-prices.ts first.`,
    );
  }
  return price;
}

// Dollars for one reply's usage. Cache reads and writes are priced as
// multiples of the model's input price.
export function costUsd(model: string, usage: TokenUsage, table: PriceTable = PRICE_TABLE): number {
  const price = priceFor(model, table);
  const inputCost = usage.inputTokens * price.inputPerMillionUsd;
  const outputCost = usage.outputTokens * price.outputPerMillionUsd;
  const cacheReadCost = usage.cacheReadTokens * price.inputPerMillionUsd * price.cacheReadMultiplier;
  const cacheWriteCost = usage.cacheWriteTokens * price.inputPerMillionUsd * table.cacheWriteMultiplier;
  return (inputCost + outputCost + cacheReadCost + cacheWriteCost) / 1e6;
}
