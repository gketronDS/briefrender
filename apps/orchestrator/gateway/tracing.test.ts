// The spans are kept in memory by OpenTelemetry's own test exporter; nothing is sent anywhere.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { InMemorySpanExporter, NodeTracerProvider, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-node';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-node';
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

// A gateway that answers every request.
function fakeGateway(): ModelGateway {
  function answer<T>(value: T): ModelReply<T> {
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

test('a model with no price is traced without a cost, and the reply still arrives', async () => {
  const { tracer, spans } = memoryTracer();

  const reply = await withTracing(fakeGateway(), tracer).sendText({ ...TEXT_REQUEST, model: 'unpriced-model' });

  assert.equal(reply.value, REPLY);
  assert.equal(onlySpan(spans()).attributes['briefrender.cost_usd'], undefined);
});
