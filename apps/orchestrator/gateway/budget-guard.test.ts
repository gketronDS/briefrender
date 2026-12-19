import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as z from 'zod';
import { withBudgetGuard } from './budget-guard.ts';
import {
  GatewayError,
  requestBody,
  type GatewayErrorCode,
  type ModelGateway,
  type ModelReply,
  type TextRequest,
  type TokenUsage,
} from './model-gateway.ts';
import { PRICE_TABLE } from './model-prices.ts';
import { MAX_REQUEST_INPUT_TOKENS, PROVIDER_OVERHEAD_TOKENS, ceilingCostUsd } from './token-estimate.ts';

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

// A counting gateway whose every request fails, with usage on the error or without.
function failingGateway(code: GatewayErrorCode, usage: TokenUsage | null) {
  const counter = { sent: 0 };
  async function fail(): Promise<never> {
    counter.sent += 1;
    throw new GatewayError(code, 'The send failed.', { usage });
  }
  const gateway: ModelGateway = { name: 'scripted', sendText: fail, sendJson: fail };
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
const smallUsageCostUsd = (100 * 2 + 50 * 10) / 1e6;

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
  // Room for one ceiling on its own, but not for a ceiling on top of one paid reply.
  const maxCostUsd = ceiling + smallUsageCostUsd / 2;
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd });

  await guarded.sendText(request);
  await assert.rejects(guarded.sendText(request), isGatewayError('over_approved_budget'));

  assert.equal(counter.sent, 1);
});

test('a budget equal to the ceiling allows the request, one billionth of a dollar less refuses it', async () => {
  const ceiling = ceilingCostUsd(requestBody(request));

  const exact = countingGateway(smallUsage);
  await withBudgetGuard(exact.gateway, { maxRequests: 1, maxCostUsd: ceiling }).sendText(request);
  assert.equal(exact.counter.sent, 1);

  const short = countingGateway(smallUsage);
  const guarded = withBudgetGuard(short.gateway, { maxRequests: 1, maxCostUsd: ceiling - 1e-9 });
  await assert.rejects(guarded.sendText(request), isGatewayError('over_approved_budget'));
  assert.equal(short.counter.sent, 0);
});

test('counts the actual usage of sent requests', async () => {
  // Below the request's ceiling (about $0.0215), so the tripwire stays quiet.
  const usage: TokenUsage = { inputTokens: 500, outputTokens: 1500, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const actualCostOfOneReply = (500 * 2 + 1500 * 10) / 1e6; // $0.016
  const ceiling = ceilingCostUsd(requestBody(request));
  const { gateway, counter } = countingGateway(usage);
  // Enough for two replies' actual cost plus one ceiling, but not for three replies plus a ceiling.
  const maxCostUsd = 2 * actualCostOfOneReply + ceiling + 0.001;
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd });

  await guarded.sendText(request); // spent 0.016
  await guarded.sendText(request); // 0.016 + ceiling passes; spent 0.032
  await guarded.sendText(request); // 0.032 + ceiling passes; spent 0.048
  await assert.rejects(guarded.sendText(request), isGatewayError('over_approved_budget'));

  assert.equal(counter.sent, 3);
});

test('a request over MAX_REQUEST_INPUT_TOKENS is too_large', async () => {
  const { gateway, counter } = countingGateway(smallUsage);
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: 1000 });
  // The bound is one token per byte plus the provider allowance.
  const largestAllowedBytes = MAX_REQUEST_INPUT_TOKENS - PROVIDER_OVERHEAD_TOKENS; // 99,500
  const hugeRequest = { ...request, prompt: 'a'.repeat(largestAllowedBytes + 1) };

  await assert.rejects(guarded.sendText(hugeRequest), isGatewayError('too_large'));
  assert.equal(counter.sent, 0);

  await guarded.sendText({ ...request, prompt: 'a'.repeat(largestAllowedBytes) });
  assert.equal(counter.sent, 1);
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

  // This relies on the guard taking its reservation before its first `await`:
  // the second call starts while the first is still waiting for its reply.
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

test('a failed send keeps its ceiling counted', async () => {
  const { gateway, counter } = failingGateway('invalid_reply', null);
  const ceiling = ceilingCostUsd(requestBody(request));
  // A budget of 2.5 ceilings: after two failed sends, a third ceiling no longer fits.
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: ceiling * 2.5 });

  await assert.rejects(guarded.sendText(request), isGatewayError('invalid_reply'));
  await assert.rejects(guarded.sendText(request), isGatewayError('invalid_reply'));
  await assert.rejects(guarded.sendText(request), isGatewayError('over_approved_budget'));

  assert.equal(counter.sent, 2);
});

test('a failed send that reports usage counts its actual cost', async () => {
  const { gateway, counter } = failingGateway('invalid_reply', smallUsage);
  const ceiling = ceilingCostUsd(requestBody(request));
  // Each failed send costs $0.0007 in fact, so many fit; counting the whole
  // ceiling instead would stop the run after the first.
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: ceiling * 1.5 });

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await assert.rejects(guarded.sendText(request), isGatewayError('invalid_reply'));
  }

  assert.equal(counter.sent, 5);
});

test('a failed send counts toward maxRequests', async () => {
  const { gateway, counter } = failingGateway('timeout', null);
  const guarded = withBudgetGuard(gateway, { maxRequests: 2, maxCostUsd: 1000 });

  await assert.rejects(guarded.sendText(request), isGatewayError('timeout'));
  await assert.rejects(guarded.sendText(request), isGatewayError('timeout'));
  await assert.rejects(guarded.sendText(request), isGatewayError('over_approved_budget'));

  assert.equal(counter.sent, 2);
});

test('a budget that is not a usable number is refused up front', () => {
  const { gateway } = countingGateway(smallUsage);
  const badBudgets = [
    { maxRequests: Number.NaN, maxCostUsd: 1 },
    { maxRequests: 1.5, maxCostUsd: 1 },
    { maxRequests: -1, maxCostUsd: 1 },
    { maxRequests: 1, maxCostUsd: Number.NaN },
    { maxRequests: 1, maxCostUsd: Number.POSITIVE_INFINITY },
    { maxRequests: 1, maxCostUsd: -0.5 },
  ];
  for (const badBudget of badBudgets) {
    assert.throws(() => withBudgetGuard(gateway, badBudget), /approved|budget/i, JSON.stringify(badBudget));
  }
  // Zero is a number a person may mean ("send nothing").
  assert.doesNotThrow(() => withBudgetGuard(gateway, { maxRequests: 0, maxCostUsd: 0 }));
});

test('a reply whose cost is not a number is invalid_reply and its ceiling stays counted', async () => {
  const nanUsage: TokenUsage = { ...smallUsage, inputTokens: Number.NaN };
  const { gateway, counter } = countingGateway(nanUsage);
  const ceiling = ceilingCostUsd(requestBody(request));
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: ceiling * 1.5 });

  await assert.rejects(guarded.sendText(request), (error) => {
    return error instanceof GatewayError && error.code === 'invalid_reply' && error.message.includes('scn_01');
  });
  // The ceiling was moved into spent, so a second ceiling no longer fits.
  await assert.rejects(guarded.sendText(request), isGatewayError('over_approved_budget'));

  assert.equal(counter.sent, 1);
});

test('a reply that costs more than its ceiling stops every later send', async () => {
  const expensiveUsage: TokenUsage = { ...smallUsage, inputTokens: 1_000_000 }; // $2 against a ceiling of about $0.03
  const { gateway, counter } = countingGateway(expensiveUsage);
  // The money budget is generous, so only the tripwire can stop the run.
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: 1000 });

  const reply = await guarded.sendText(request);
  assert.equal(reply.value, 'ok'); // the reply itself is still returned

  await assert.rejects(guarded.sendText(request), (error) => {
    return (
      error instanceof GatewayError &&
      error.code === 'over_approved_budget' &&
      /A reply for scn_01 cost more than its estimated maximum \(\$2\.\d+ against \$0\.\d+\), so the run was stopped before sending anything else\./.test(
        error.message,
      )
    );
  });
  assert.equal(counter.sent, 1);
});

test('a request with an unusable maxTokens is refused before sending and leaves the budget unchanged', async () => {
  const ceiling = ceilingCostUsd(requestBody(request));
  for (const badMaxTokens of [Number.NaN, -1_000_000]) {
    const { gateway, counter } = countingGateway(smallUsage);
    // Room for one normal request and not for a second after the first is paid for.
    const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: ceiling + smallUsageCostUsd / 2 });

    await assert.rejects(guarded.sendText({ ...request, maxTokens: badMaxTokens }), isGatewayError('invalid_request'));
    assert.equal(counter.sent, 0);

    // The refused request reserved nothing: exactly one normal request still fits.
    await guarded.sendText(request);
    await assert.rejects(guarded.sendText(request), isGatewayError('over_approved_budget'));
    assert.equal(counter.sent, 1, String(badMaxTokens));
  }
});

test('a ceiling that cannot be worked out refuses the request', async () => {
  const brokenTable = {
    ...PRICE_TABLE,
    models: { 'claude-sonnet-5-5': { inputPerMillionUsd: Number.NaN, outputPerMillionUsd: 10, cacheReadMultiplier: 0.05 } },
  };
  const { gateway, counter } = countingGateway(smallUsage);
  const guarded = withBudgetGuard(gateway, { maxRequests: 1, maxCostUsd: 100 }, brokenTable);

  await assert.rejects(guarded.sendText(request), (error) => {
    return (
      error instanceof GatewayError &&
      error.code === 'invalid_request' &&
      error.message.includes('could not be worked out')
    );
  });
  assert.equal(counter.sent, 0);
});

// A gateway whose replies wait until the test releases them, so a request can be
// observed while it is still in flight.
function heldGateway(usage: TokenUsage) {
  const counter = { sent: 0 };
  const releases: (() => void)[] = [];
  async function reply(): Promise<ModelReply<string>> {
    counter.sent += 1;
    await new Promise<void>((resolve) => releases.push(resolve));
    return { value: 'ok', usage, fromCache: false };
  }
  const gateway: ModelGateway = { name: 'scripted', sendText: reply, sendJson: reply as ModelGateway['sendJson'] };
  return { gateway, counter, releaseAll: () => releases.splice(0).forEach((release) => release()) };
}

test('readCount starts at zero', () => {
  const { gateway } = countingGateway(smallUsage);
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: 100 });

  assert.deepEqual(guarded.readCount(), { requestsSent: 0, requestsInFlight: 0, countedCostUsd: 0 });
});

test('readCount after a successful send counts its actual cost', async () => {
  const { gateway } = countingGateway(smallUsage);
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: 100 });

  await guarded.sendText(request);

  assert.deepEqual(guarded.readCount(), { requestsSent: 1, requestsInFlight: 0, countedCostUsd: smallUsageCostUsd });
});

test('readCount after a failed send of unknown cost counts its whole ceiling', async () => {
  const { gateway } = failingGateway('timeout', null);
  const ceiling = ceilingCostUsd(requestBody(request));
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: 100 });

  await assert.rejects(guarded.sendText(request), isGatewayError('timeout'));

  assert.deepEqual(guarded.readCount(), { requestsSent: 1, requestsInFlight: 0, countedCostUsd: ceiling });
});

test('readCount after a failed send that reported usage counts its actual cost', async () => {
  const { gateway } = failingGateway('invalid_reply', smallUsage);
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: 100 });

  await assert.rejects(guarded.sendText(request), isGatewayError('invalid_reply'));

  assert.deepEqual(guarded.readCount(), { requestsSent: 1, requestsInFlight: 0, countedCostUsd: smallUsageCostUsd });
});

test('readCount counts the whole ceiling of a request still in flight', async () => {
  const { gateway, releaseAll } = heldGateway(smallUsage);
  const ceiling = ceilingCostUsd(requestBody(request));
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: 100 });

  const pending = guarded.sendText(request);
  assert.deepEqual(guarded.readCount(), { requestsSent: 1, requestsInFlight: 1, countedCostUsd: ceiling });

  releaseAll();
  await pending;
  assert.deepEqual(guarded.readCount(), { requestsSent: 1, requestsInFlight: 0, countedCostUsd: smallUsageCostUsd });
});

test('readCount is unchanged by a request refused before sending', async () => {
  const { gateway, counter } = countingGateway(smallUsage);
  const guarded = withBudgetGuard(gateway, { maxRequests: 1, maxCostUsd: 100 });
  await guarded.sendText(request);
  const before = guarded.readCount();

  await assert.rejects(guarded.sendText(request), isGatewayError('over_approved_budget'));
  await assert.rejects(guarded.sendText({ ...request, model: 'claude-made-up' }), isGatewayError('unknown_model'));

  assert.deepEqual(guarded.readCount(), before);
  assert.equal(counter.sent, 1);
});

test('after stop, every send is refused before sending and the count is unchanged', async () => {
  const { gateway, counter } = countingGateway(smallUsage);
  const guarded = withBudgetGuard(gateway, { maxRequests: 10, maxCostUsd: 100 });
  await guarded.sendText(request);
  const before = guarded.readCount();

  guarded.stop('The run was interrupted.');

  await assert.rejects(guarded.sendText(request), (error) => {
    return error instanceof GatewayError && error.code === 'over_approved_budget' && error.message === 'The run was interrupted.';
  });
  await assert.rejects(guarded.sendJson({ ...request, schemaName: 'reply', schema: z.string() }), isGatewayError('over_approved_budget'));
  assert.equal(counter.sent, 1);
  assert.deepEqual(guarded.readCount(), before);
});
