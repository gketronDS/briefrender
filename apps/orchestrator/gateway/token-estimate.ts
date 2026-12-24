// Two figures for a request's input size, both made without asking Anthropic
// (the token-counting endpoint is never called):
//   - `estimateInputTokens`: the expected size, shown in previews. A guess.
//   - `maxInputTokens`: a bound the budget guard relies on.

import { canonicalJson, type MessagesRequestBody } from './model-gateway.ts';
import { PRICE_TABLE, costUsd, type PriceTable } from './model-prices.ts';

// Deliberately low (English text is nearer 4 bytes a token), so the estimate leans high.
// It is still only a guess: digit runs, ids and base64-like text can need more tokens than this.
export const ESTIMATED_BYTES_PER_TOKEN = 3;
// A little for the message framing the API adds around the text.
export const MESSAGE_OVERHEAD_TOKENS = 10;
// A single request whose bound (`maxInputTokens`) is above this is refused, before anything is sent.
export const MAX_REQUEST_INPUT_TOKENS = 100_000;
// An allowance for what the provider adds around the text: message framing and
// the instructions it adds for structured output. Their exact size is not
// documented, which is why the budget guard also stops the run if a reply
// ever costs more than its ceiling.
export const PROVIDER_OVERHEAD_TOKENS = 500;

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

// A bound on the input: a token covers at least one byte of text, so the byte
// count of the prompt and the schema cannot be fewer tokens than that, plus the
// allowance for what the provider adds.
export function maxInputTokens(body: MessagesRequestBody): number {
  const prompt = body.messages[0].content[0].text;
  const promptBytes = Buffer.byteLength(prompt, 'utf8');
  const schema = body.output_config?.format.schema;
  const schemaBytes = schema === undefined ? 0 : Buffer.byteLength(canonicalJson(schema), 'utf8');
  return promptBytes + schemaBytes + PROVIDER_OVERHEAD_TOKENS;
}

// The most this request is expected to cost: the bounded input, plus a reply
// that uses every token of max_tokens.
export function ceilingCostUsd(body: MessagesRequestBody, table: PriceTable = PRICE_TABLE): number {
  const worstCaseUsage = {
    inputTokens: maxInputTokens(body),
    outputTokens: body.max_tokens,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
  return costUsd(body.model, worstCaseUsage, table);
}
