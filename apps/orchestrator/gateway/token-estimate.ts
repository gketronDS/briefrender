// An estimate of how many tokens a request will use, made without asking
// Anthropic (the token-counting endpoint is never called). It is meant to be
// too high rather than too low, so a ceiling built from it is safe.

import { canonicalJson, type MessagesRequestBody } from './model-gateway.ts';
import { PRICE_TABLE, costUsd, type PriceTable } from './model-prices.ts';

// Deliberately low (English text is nearer 4 bytes a token), so estimates run high.
export const ESTIMATED_BYTES_PER_TOKEN = 3;
// A little for the message framing the API adds around the text.
export const MESSAGE_OVERHEAD_TOKENS = 10;
// A single request estimated above this is refused, before anything is sent.
export const MAX_REQUEST_INPUT_TOKENS = 100_000;

function tokensForBytes(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / ESTIMATED_BYTES_PER_TOKEN);
}

export function estimateInputTokens(body: MessagesRequestBody): number {
  const prompt = body.messages[0].content[0].text;
  const promptTokens = tokensForBytes(prompt);
  // The output schema is sent with the request, so it counts as input too.
  const schema = body.output_config?.format.schema;
  const schemaTokens = schema === undefined ? 0 : tokensForBytes(canonicalJson(schema));
  return promptTokens + schemaTokens + MESSAGE_OVERHEAD_TOKENS;
}

// The most this request can cost: the estimated input, plus a reply that
// uses every token of max_tokens.
export function ceilingCostUsd(body: MessagesRequestBody, table: PriceTable = PRICE_TABLE): number {
  const worstCaseUsage = {
    inputTokens: estimateInputTokens(body),
    outputTokens: body.max_tokens,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
  return costUsd(body.model, worstCaseUsage, table);
}
