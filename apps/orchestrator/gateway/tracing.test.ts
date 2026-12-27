// The spans are kept in memory by OpenTelemetry's own test exporter; nothing is sent anywhere.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT_CONTEXT, SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, NodeTracerProvider, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-node';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-node';
import * as z from 'zod';
import { withBudgetGuard } from './budget-guard.ts';
import { GatewayError } from './model-gateway.ts';
import type { JsonRequest, ModelGateway, ModelReply, TextRequest, TokenUsage } from './model-gateway.ts';
import { withReplyCache } from './reply-cache.ts';
import { withTracing } from './tracing.ts';

const PROMPT = 'Secret deck text in the prompt';
const REPLY = 'Secret text in the reply';
// At 2 dollars in and 10 dollars out per million tokens: 0.0002 + 0.0002 = 0.0004 dollars.
const USAGE: TokenUsage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 };
const TEXT_REQUEST: TextRequest = {
  stage: 'annotate',
  label: 'el_1_2',
  model: 'claude-sonnet-5-5',
  maxTokens: 500,
  prompt: PROMPT,
};
const JSON_REQUEST: JsonRequest<{ outline: string }> = {
  ...TEXT_REQUEST,
  stage: 'outline',
  label: 'outline',
  schemaName: 'Outline',
  schema: z.object({ outline: z.string() }),
};

// A gateway that answers every request, or fails every request with `failure`.
function fakeGateway(failure?: Error): ModelGateway {
  function answer<T>(value: T): ModelReply<T> {
    if (failure !== undefined) throw failure;
    return { value, usage: USAGE, fromCache: false };
  }
  return {
    name: 'anthropic',
    async sendText() {
      return answer(REPLY);
    },
    async sendJson<T>(request: JsonRequest<T>) {
      return answer(request.schema.parse({ outline: REPLY }));
    },
  };
}

function memoryTracer() {
  const exporter = new InMemorySpanExporter();
  const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  return { tracer: provider.getTracer('test'), spans: () => exporter.getFinishedSpans() };
}

function onlySpan(spans: ReadableSpan[]): ReadableSpan {
  assert.equal(spans.length, 1);
  return spans[0]!;
}

test('a request opens one span with its stage, label, model, tokens and cost', async () => {
  const { tracer, spans } = memoryTracer();
  const gateway = withTracing(fakeGateway(), tracer);

  const reply = await gateway.sendText(TEXT_REQUEST);

  assert.deepEqual(reply, { value: REPLY, usage: USAGE, fromCache: false });
  assert.equal(gateway.name, 'anthropic');
  const span = onlySpan(spans());
  assert.equal(span.name, 'briefrender.annotate');
  assert.deepEqual(span.attributes, {
    'briefrender.gateway': 'anthropic',
    'briefrender.stage': 'annotate',
    'briefrender.label': 'el_1_2',
    'gen_ai.request.model': 'claude-sonnet-5-5',
    'gen_ai.request.max_tokens': 500,
    'gen_ai.usage.input_tokens': 100,
    'gen_ai.usage.output_tokens': 20,
    'briefrender.cost_usd': 0.0004,
    'briefrender.from_cache': false,
    'briefrender.outcome': 'ok',
  });
});

test('prompt and reply text are attached only when content capture is on', async () => {
  const withoutContent = memoryTracer();
  await withTracing(fakeGateway(), withoutContent.tracer).sendJson(JSON_REQUEST);
  const plainSpan = onlySpan(withoutContent.spans());
  assert.equal(plainSpan.name, 'briefrender.outline');
  assert.ok(!JSON.stringify(plainSpan.attributes).includes('Secret'));

  const withContent = memoryTracer();
  const gateway = withTracing(fakeGateway(), withContent.tracer, { includeContent: true });
  await gateway.sendText(TEXT_REQUEST);
  await gateway.sendJson(JSON_REQUEST);
  const [textSpan, jsonSpan] = withContent.spans();
  assert.equal(textSpan?.attributes['briefrender.prompt'], PROMPT);
  assert.equal(textSpan?.attributes['briefrender.reply'], REPLY);
  assert.equal(jsonSpan?.attributes['briefrender.reply'], JSON.stringify({ outline: REPLY }));
});

test('a reply from the cache is traced too, at no cost', async () => {
  const cacheFolder = await mkdtemp(join(tmpdir(), 'briefrender-tracing-'));
  try {
    const { tracer, spans } = memoryTracer();
    const gateway = withTracing(withReplyCache(fakeGateway(), cacheFolder), tracer);

    await gateway.sendText(TEXT_REQUEST);
    await gateway.sendText(TEXT_REQUEST);

    const seen = spans().map((span) => [span.attributes['briefrender.from_cache'], span.attributes['briefrender.cost_usd']]);
    assert.deepEqual(seen, [
      [false, 0.0004],
      [true, 0],
    ]);
  } finally {
    await rm(cacheFolder, { recursive: true, force: true });
  }
});

test('a failed request is rethrown unchanged and traced with its code, not its message', async () => {
  const { tracer, spans } = memoryTracer();
  const failure = new GatewayError('provider_error', 'Secret message', { requestLabel: 'el_1_2' });

  await assert.rejects(withTracing(fakeGateway(failure), tracer).sendText(TEXT_REQUEST), (error) => error === failure);

  const span = onlySpan(spans());
  assert.equal(span.attributes['briefrender.outcome'], 'failed');
  assert.equal(span.attributes['briefrender.error_code'], 'provider_error');
  // What it cost is not known, so no cost is claimed.
  assert.equal(span.attributes['briefrender.cost_usd'], undefined);
  assert.deepEqual(span.status, { code: SpanStatusCode.ERROR, message: 'provider_error' });
  assert.ok(!JSON.stringify([span.attributes, span.status, span.events]).includes('Secret'));
});

test('a failed request that was billed is traced with the tokens and cost it used', async () => {
  const { tracer, spans } = memoryTracer();
  const failure = new GatewayError('invalid_reply', 'cut off', { usage: USAGE });

  await assert.rejects(withTracing(fakeGateway(failure), tracer).sendText(TEXT_REQUEST));

  const span = onlySpan(spans());
  assert.equal(span.attributes['gen_ai.usage.output_tokens'], 20);
  assert.equal(span.attributes['briefrender.cost_usd'], 0.0004);
});

test('an error that is not a GatewayError is traced as unexpected_error', async () => {
  const { tracer, spans } = memoryTracer();

  await assert.rejects(withTracing(fakeGateway(new Error('Secret')), tracer).sendText(TEXT_REQUEST));

  assert.equal(onlySpan(spans()).attributes['briefrender.error_code'], 'unexpected_error');
});

test('a request the budget guard refuses is traced as refused, though nothing was sent', async () => {
  const { tracer, spans } = memoryTracer();
  const guarded = withBudgetGuard(fakeGateway(), { maxRequests: 0, maxCostUsd: 1 });

  await assert.rejects(withTracing(guarded, tracer).sendText(TEXT_REQUEST));

  assert.equal(onlySpan(spans()).attributes['briefrender.error_code'], 'over_approved_budget');
});

test('a model with no price is traced without a cost, and the reply still arrives', async () => {
  const { tracer, spans } = memoryTracer();

  const reply = await withTracing(fakeGateway(), tracer).sendText({ ...TEXT_REQUEST, model: 'unpriced-model' });

  assert.equal(reply.value, REPLY);
  assert.equal(onlySpan(spans()).attributes['briefrender.cost_usd'], undefined);
});

test('the parent is asked for at each request', async () => {
  const { tracer, spans } = memoryTracer();
  const step = tracer.startSpan('step');
  const parentContext = () => trace.setSpan(ROOT_CONTEXT, step);

  await withTracing(fakeGateway(), tracer, { parentContext }).sendText(TEXT_REQUEST);

  assert.equal(onlySpan(spans()).parentSpanContext?.spanId, step.spanContext().spanId);
});
