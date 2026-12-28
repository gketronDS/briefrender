// How a paid voice run is shown in Langfuse, with the real span processor and the spans kept in
// memory. The numbers are made up; nothing is sent.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-node';
import type { PlanTrace } from './langfuse-run.ts';
import { flushTracing, readTracingSettings, startTracing } from './langfuse-setup.ts';
import { MemoryTraceExporter } from './testing/memory-trace-exporter.ts';
import type { VoiceRunFacts } from './voice-facts.ts';

const DECISION = readTracingSettings({ LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' }, { kind: 'on' });
const PLAN: PlanTrace = {
  environment: 'paid',
  sessionId: '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11',
  traceId: '0af7651916cd43dd8448eb211c80319c',
  rootSpanId: 'b7ad6b7169203331',
  prompts: [],
};
const at = (seconds: number): Date => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));
const RUN: VoiceRunFacts = {
  outcome: 'failed',
  model: 'eleven_multilingual_v2',
  usdPer1000Characters: 0.08,
  approvedRequests: 5,
  startedAt: at(0),
  endedAt: at(9),
  requests: [
    { outcome: 'saved', characters: 1000, reportedCharacterCost: 500, sentAt: at(1), endedAt: at(3) },
    { outcome: 'uncertain', characters: 500, reportedCharacterCost: null, sentAt: at(3), endedAt: at(5) },
    { outcome: 'refused', characters: 200, reportedCharacterCost: null, sentAt: at(5), endedAt: at(6) },
  ],
};

async function recorded(plan: PlanTrace | null): Promise<{ run: ReadableSpan; requests: ReadableSpan[] }> {
  const exporter = new MemoryTraceExporter();
  const tracing = await startTracing(DECISION, exporter, async () => PLAN);
  tracing?.recordVoice(plan, RUN);
  assert.equal(await flushTracing(), null);
  const spans = exporter.getFinishedSpans();
  const run = spans.find((span) => span.name === 'briefrender.voice');
  const requests = spans.filter((span) => span.name === 'briefrender.voice_request');
  assert.ok(run !== undefined);
  assert.equal(spans.length, 1 + requests.length);
  return { run, requests };
}

// The attributes of one observation, without what every one has.
function ownAttributes(span: ReadableSpan): Record<string, unknown> {
  const shared = ['langfuse.environment', 'session.id', 'langfuse.session.id', 'langfuse.version'];
  const own = Object.entries(span.attributes).filter(([name]) => !shared.includes(name));
  return Object.fromEntries(own.map(([name, value]) => [name.replace('langfuse.observation.', ''), value]));
}

test('each request is a generation, and only what was saved has a cost', async () => {
  const { requests } = await recorded(PLAN);
  const common = { type: 'generation', 'model.name': 'eleven_multilingual_v2' };
  assert.deepEqual(requests.map(ownAttributes), [
    {
      ...common,
      usage_details: '{"characters":1000}',
      cost_details: '{"total":0.08}',
      'metadata.outcome': '"saved"',
      'metadata.characters': '1000',
      'metadata.reported_character_cost': '500',
    },
    {
      ...common,
      level: 'WARNING',
      status_message: 'uncertain',
      'metadata.outcome': '"uncertain"',
      'metadata.characters': '500',
      'metadata.possible_further_cost_usd': '0.04',
    },
    {
      ...common,
      cost_details: '{"total":0}',
      level: 'ERROR',
      status_message: 'refused',
      'metadata.outcome': '"refused"',
      'metadata.characters': '200',
    },
  ]);
  assert.deepEqual(requests.map((span) => span.duration), [[2, 0], [2, 0], [1, 0]]);
});

test('the run holds the counts and no cost, which would be added twice', async () => {
  const { run } = await recorded(PLAN);
  assert.deepEqual(ownAttributes(run), {
    type: 'span',
    level: 'WARNING',
    'metadata.outcome': '"failed"',
    'metadata.model': '"eleven_multilingual_v2"',
    'metadata.usd_per_1000_characters': '0.08',
    'metadata.requests_approved': '5',
    'metadata.requests_sent': '3',
    'metadata.requests_saved': '1',
    'metadata.requests_refused': '1',
    'metadata.requests_uncertain': '1',
    'metadata.characters_sent': '1700',
    'metadata.possible_further_cost_usd': '0.04',
  });
});

test('it joins the trace of the plan run, or is a trace of its own', async () => {
  const joined = await recorded(PLAN);
  assert.equal(joined.run.parentSpanContext?.spanId, PLAN.rootSpanId);
  const alone = await recorded(null);
  assert.equal(alone.run.parentSpanContext, undefined);
  assert.notEqual(alone.run.spanContext().traceId, PLAN.traceId);

  for (const { run, requests } of [joined, alone]) {
    for (const request of requests) {
      assert.equal(request.parentSpanContext?.spanId, run.spanContext().spanId);
      assert.equal(request.spanContext().traceId, run.spanContext().traceId);
      assert.equal(request.attributes['session.id'], PLAN.sessionId);
      assert.equal(request.attributes['langfuse.environment'], 'paid');
    }
  }
  assert.equal(joined.run.spanContext().traceId, PLAN.traceId);
});
