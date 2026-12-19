import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as z from 'zod';
import { canonicalJson, requestBody, type JsonRequest, type TextRequest } from './model-gateway.ts';
import { PROVIDER_OVERHEAD_TOKENS, ceilingCostUsd, estimateInputTokens, maxInputTokens } from './token-estimate.ts';

function textRequestWith(prompt: string, overrides: Partial<TextRequest> = {}): TextRequest {
  return { stage: 'narration', label: 'scn_01', model: 'claude-sonnet-5-5', maxTokens: 2048, prompt, ...overrides };
}

test('a text request is bytes / 3 rounded up plus 10', () => {
  assert.equal(estimateInputTokens(requestBody(textRequestWith('abcdef'))), 12);
  // '€' is three bytes in UTF-8: one token plus the overhead.
  assert.equal(estimateInputTokens(requestBody(textRequestWith('€'))), 11);
});

test("a JSON request adds its schema's bytes / 3", () => {
  const schema = z.object({ sentences: z.array(z.string()) });
  const request: JsonRequest<{ sentences: string[] }> = {
    ...textRequestWith('abcdef'),
    schemaName: 'narration',
    schema,
  };
  const body = requestBody(request);
  const schemaText = canonicalJson(body.output_config?.format.schema);
  const schemaTokens = Math.ceil(Buffer.byteLength(schemaText, 'utf8') / 3);
  assert.ok(schemaTokens > 0);
  // 'abcdef' is 2 tokens, plus the schema, plus the 10 of overhead.
  assert.equal(estimateInputTokens(body), 2 + schemaTokens + 10);
});

test('ceilingCostUsd counts max_tokens as output', () => {
  const body = requestBody(textRequestWith('x'.repeat(3000)));
  assert.equal(estimateInputTokens(body), 1010);
  // The bound counts one token per byte, plus the provider allowance.
  assert.equal(ceilingCostUsd(body), ((3000 + 500) * 2 + 2048 * 10) / 1e6);
});

test('maxInputTokens counts one token per byte plus the provider allowance', () => {
  assert.equal(PROVIDER_OVERHEAD_TOKENS, 500);
  assert.equal(maxInputTokens(requestBody(textRequestWith('abcdef'))), 6 + 500);
  assert.equal(maxInputTokens(requestBody(textRequestWith('€'))), 3 + 500);
});

test('maxInputTokens never falls below the estimate and counts the schema bytes', () => {
  const schema = z.object({ sentences: z.array(z.string()) });
  const request: JsonRequest<{ sentences: string[] }> = {
    ...textRequestWith('abcdef'),
    schemaName: 'narration',
    schema,
  };
  const body = requestBody(request);
  const schemaBytes = Buffer.byteLength(canonicalJson(body.output_config?.format.schema), 'utf8');
  assert.equal(maxInputTokens(body), 6 + schemaBytes + 500);
  assert.ok(maxInputTokens(body) >= estimateInputTokens(body));
});
