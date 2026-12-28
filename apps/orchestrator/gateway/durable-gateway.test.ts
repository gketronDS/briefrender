import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import * as z from 'zod';
import type { CallOutcome, CallRecord, CallToOpen, OpenedCall } from '../../../packages/server/src/jobs/model-calls.ts';
import { createAnthropicGateway } from './anthropic-gateway.ts';
import { withBudgetGuard } from './budget-guard.ts';
import { withDurableCalls } from './durable-gateway.ts';
import type { DurableGateway } from './durable-gateway.ts';
import { GatewayError, requestBody } from './model-gateway.ts';
import type { GatewayErrorCode, JsonRequest, TextRequest } from './model-gateway.ts';
import { ceilingCostUsd } from './token-estimate.ts';
import { createFakeAnthropicFetch } from './testing/fake-anthropic.ts';
import type { FakeAnswer } from './testing/fake-anthropic.ts';

const QUESTION: TextRequest = { stage: 'annotate', label: 'el_1', model: 'claude-haiku-5-5', maxTokens: 100, prompt: 'What is shown?' };
const JSON_QUESTION: JsonRequest<{ count: number }> = { ...QUESTION, label: 'outline', schemaName: 'Count', schema: z.object({ count: z.number() }) };
const USAGE = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };

// What happened, in order: 'open', 'send', then the outcome.
let events: string[];
let openedCalls: CallToOpen[];
let outcomes: CallOutcome[];
let stop: AbortController;

beforeEach(() => {
  events = [];
  openedCalls = [];
  outcomes = [];
  stop = new AbortController();
});

function recordAnswering(opened: OpenedCall): CallRecord {
  return {
    open: async (call) => {
      events.push('open');
      openedCalls.push(call);
      return opened;
    },
    settle: async (_callId, outcome) => {
      events.push(outcome.kind);
      outcomes.push(outcome);
    },
  };
}

function gateway(answer: FakeAnswer, opened: OpenedCall = { kind: 'send' }, budget = { maxRequests: 5, maxCostUsd: 1 }): DurableGateway {
  const fake = createFakeAnthropicFetch(() => {
    events.push('send');
    return answer;
  });
  const paid = createAnthropicGateway({ apiKey: 'test-key-not-real', fetch: fake.fetch });
  return withDurableCalls(withBudgetGuard(paid, budget), recordAnswering(opened), stop.signal);
}

function hasCode(code: GatewayErrorCode): (error: unknown) => boolean {
  return (error) => error instanceof GatewayError && error.code === code;
}

test('a request is written down before it is sent, and its answer before it is used', async () => {
  const reply = await gateway({ text: 'A chart.' }).sendText(QUESTION);
  assert.deepEqual(reply, { value: 'A chart.', usage: USAGE, fromCache: false });
  assert.deepEqual(events, ['open', 'send', 'answered']);
  assert.equal(openedCalls[0].ceilingUsd, ceilingCostUsd(requestBody(QUESTION)));
  const [outcome] = outcomes;
  assert.ok(outcome.kind === 'answered' && outcome.costUsd !== null && outcome.costUsd > 0);
  assert.deepEqual(outcome.answer, { value: 'A chart.', usage: USAGE });
});

test('a kept answer is given without sending', async () => {
  const kept: OpenedCall = { kind: 'answered', answer: { value: { count: 3 }, usage: USAGE } };
  assert.deepEqual(await gateway({ text: '' }, kept).sendJson(JSON_QUESTION), { value: { count: 3 }, usage: USAGE, fromCache: true });
  assert.deepEqual(events, ['open']);
  await assert.rejects(gateway({ text: '' }, { kind: 'answered', answer: { value: 'three', usage: USAGE } }).sendJson(JSON_QUESTION), hasCode('cache_corrupt'));
});

test('nothing is sent when the record does not allow it', async () => {
  const cases: [OpenedCall, GatewayErrorCode][] = [
    [{ kind: 'uncertain' }, 'answer_missing'],
    [{ kind: 'over_budget', maxCostUsd: 1, maxRequests: 2 }, 'over_approved_budget'],
    [{ kind: 'stopped' }, 'stopped'],
    [{ kind: 'failed', answer: { code: 'refused', message: 'The model refused.', usage: USAGE } }, 'refused'],
  ];
  for (const [opened, code] of cases) {
    await assert.rejects(gateway({ text: '' }, opened).sendText(QUESTION), hasCode(code));
  }
  assert.ok(!events.includes('send'));
});

test('a request that could not be written down is not sent, and leaves nothing to ask about', async () => {
  const record: CallRecord = { ...recordAnswering({ kind: 'send' }), open: async () => { throw new Error('the reply was lost'); } };
  const paid = createAnthropicGateway({ apiKey: 'test-key-not-real', fetch: async () => { throw new Error('it was sent'); } });
  await assert.rejects(withDurableCalls(paid, record, stop.signal).sendText(QUESTION), /the reply was lost/);
  assert.deepEqual(events, ['not_sent']);
});

test('a reply that was billed but cannot be used is kept as a failure with its cost', async () => {
  await assert.rejects(gateway({ text: 'not JSON' }).sendJson(JSON_QUESTION), hasCode('invalid_reply'));
  const [outcome] = outcomes;
  assert.ok(outcome.kind === 'failed' && outcome.costUsd !== null && outcome.costUsd > 0);
});

test('an error answer of the service is a failure of unknown cost', async () => {
  await assert.rejects(gateway({ status: 529 }).sendText(QUESTION), hasCode('provider_error'));
  const [outcome] = outcomes;
  assert.ok(outcome.kind === 'failed' && outcome.costUsd === null);
});

test('a connection that broke leaves the request unknown', async () => {
  const broken = createAnthropicGateway({ apiKey: 'test-key-not-real', fetch: async () => { throw new TypeError('fetch failed'); } });
  const durable = withDurableCalls(broken, recordAnswering({ kind: 'send' }), stop.signal);
  await assert.rejects(durable.sendText(QUESTION), hasCode('network_error'));
  assert.deepEqual(outcomes, [{ kind: 'unknown' }]);
});

test('a request that the budget guard refuses never left', async () => {
  await assert.rejects(gateway({ text: '' }, { kind: 'send' }, { maxRequests: 0, maxCostUsd: 0 }).sendText(QUESTION), hasCode('over_approved_budget'));
  assert.deepEqual(events, ['open', 'not_sent']);
});

test('two equal requests at the same moment are one', async () => {
  const durable = gateway({ text: 'A chart.' });
  const replies = await Promise.all([durable.sendText(QUESTION), durable.sendText({ ...QUESTION, label: 'el_2' })]);
  assert.deepEqual(replies.map(({ value }) => value), ['A chart.', 'A chart.']);
  assert.deepEqual(events, ['open', 'send', 'answered']);
});

test('after a stop nothing new is sent, and what is under way is waited for', async () => {
  const durable = gateway({ text: 'A chart.' });
  const reply = durable.sendText(QUESTION);
  await new Promise((resolve) => { setImmediate(resolve); });
  stop.abort();
  await durable.allSettled();
  assert.equal((await reply).value, 'A chart.');
  await assert.rejects(durable.sendText({ ...QUESTION, prompt: 'And this?' }), hasCode('stopped'));
  assert.deepEqual(events, ['open', 'send', 'answered']);
});
