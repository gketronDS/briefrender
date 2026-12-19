import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withBudgetGuard } from './budget-guard.ts';
import {
  GatewayError,
  requestBody,
  type ModelGateway,
  type ModelReply,
  type TextRequest,
  type TokenUsage,
} from './model-gateway.ts';
import { MAX_REQUEST_INPUT_TOKENS, ceilingCostUsd } from './token-estimate.ts';

// A counting gateway that answers every request with the given usage.
function countingGateway(usage: TokenUsage) {
  const counter = { sent: 0 };
  async function reply(): Promise<ModelReply<string>> {
    counter.sent += 1;
    return { value: 'ok', usage, fromCache: false };
  }
  const gateway: ModelGateway = { name: 'scripted', sendText: reply, sendJson: reply as ModelGateway['sendJson'] };
  return { gateway, counter };
}

const request: TextRequest = {
  stage: 'narration',
  label: 'scn_01',
  model: 'claude-sonnet-5-5',
  maxTokens: 2048,
  prompt: 'Say something short.',
};

const smallUsage: TokenUsage = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 };

function isGatewayError(code: string) {
  return (error: unknown) => error instanceof GatewayError && error.code === code;
}

test('refuses the request past maxRequests before sending', async () => {
  const { gateway, counter } = countingGateway(smallUsage);
  const guarded = withBudgetGuard(gateway, { maxRequests: 2, maxCostUsd: 100 });

  await guarded.sendText(request);
  await guarded.sendText(request);
  await assert.rejects(guarded.sendText(request), isGatewayError('over_approved_budget'));

  assert.equal(counter.sent, 2);
});

test("refuses when spent plus this request's ceiling passes maxCostUsd", async () => {
  const { gateway, counter } = countingGateway(smallUsage);
  const ceiling = ceilingCostUsd(requestBody(request));
  const actualCostOfOneReply = (100 * 2 + 50 * 10) / 1e6;
  // Room for one ceiling on its own, but not for a ceiling on top of one paid reply.
  const maxCostUsd = ceiling + actualCostOfOneReply / 2;
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd });

  await guarded.sendText(request);
  await assert.rejects(guarded.sendText(request), isGatewayError('over_approved_budget'));

  assert.equal(counter.sent, 1);
});

test('counts the actual usage of sent requests', async () => {
  const usage: TokenUsage = { inputTokens: 100_000, outputTokens: 10_000, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const actualCostOfOneReply = (100_000 * 2 + 10_000 * 10) / 1e6; // $0.30
  const ceiling = ceilingCostUsd(requestBody(request));
  const { gateway, counter } = countingGateway(usage);
  // Enough for two replies' actual cost plus one ceiling, but not for three replies plus a ceiling.
  const maxCostUsd = 2 * actualCostOfOneReply + ceiling + 0.01;
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd });

  await guarded.sendText(request); // spent 0.30
  await guarded.sendText(request); // 0.30 + ceiling passes; spent 0.60
  await guarded.sendText(request); // 0.60 + ceiling passes; spent 0.90
  await assert.rejects(guarded.sendText(request), isGatewayError('over_approved_budget'));

  assert.equal(counter.sent, 3);
});

test('a request over MAX_REQUEST_INPUT_TOKENS is too_large', async () => {
  const { gateway, counter } = countingGateway(smallUsage);
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: 1000 });
  // 300,001 bytes / 3 rounds up to 100,001 tokens, plus overhead.
  const hugeRequest = { ...request, prompt: 'a'.repeat(3 * MAX_REQUEST_INPUT_TOKENS + 1) };

  await assert.rejects(guarded.sendText(hugeRequest), isGatewayError('too_large'));

  assert.equal(counter.sent, 0);
});

test('an unknown model is refused before sending', async () => {
  const { gateway, counter } = countingGateway(smallUsage);
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: 1000 });

  await assert.rejects(guarded.sendText({ ...request, model: 'claude-made-up' }), isGatewayError('unknown_model'));

  assert.equal(counter.sent, 0);
});

test('requests started together cannot all pass a budget that fits one', async () => {
  const { gateway, counter } = countingGateway(smallUsage);
  const ceiling = ceilingCostUsd(requestBody(request));
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: ceiling * 1.5 });

  const outcomes = await Promise.allSettled([guarded.sendText(request), guarded.sendText(request)]);

  assert.deepEqual(
    outcomes.map((outcome) => outcome.status),
    ['fulfilled', 'rejected'],
  );
  assert.equal(counter.sent, 1);
});

test('the guard reports the name of the gateway it wraps', () => {
  const { gateway } = countingGateway(smallUsage);
  assert.equal(withBudgetGuard(gateway, { maxRequests: 1, maxCostUsd: 1 }).name, 'scripted');
});
