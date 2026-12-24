// A traced run through the real director graph and the real Langfuse span processor. The
// spans are kept in memory instead of being sent; no test here opens a connection.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-node';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { runDirector } from '../director/director-graph.ts';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import { defaultPlanSettings } from '../director/plan-settings.ts';
import { readInputDeck } from '../director/testing/reference-runs.ts';
import { flushTracing, startTracing } from './langfuse-setup.ts';
import type { RunTracing } from './langfuse-run.ts';
import type { ModelGateway } from './model-gateway.ts';
import { MemoryTraceExporter } from './testing/memory-trace-exporter.ts';

const PUBLIC_KEY = 'public-not-real';
const SECRET_KEY = 'secret-not-real';
const TRACED_ENV = {
  BRIEFRENDER_TRACING: 'langfuse',
  LANGFUSE_BASE_URL: 'http://localhost:3000',
  LANGFUSE_PUBLIC_KEY: PUBLIC_KEY,
  LANGFUSE_SECRET_KEY: SECRET_KEY,
};

async function start(exporter: SpanExporter, extraEnv: Record<string, string> = {}): Promise<RunTracing> {
  const tracing = await startTracing({ ...TRACED_ENV, ...extraEnv }, exporter);
  assert.ok(tracing !== null);
  return tracing;
}

function runTraced(deck: Deck, tracing: RunTracing, gateway: ModelGateway = createFreeStandInGateway()) {
  return runDirector(deck, tracing.traceGateway(gateway), defaultPlanSettings(deck));
}

function spanNamed(spans: ReadableSpan[], name: string): ReadableSpan {
  const matches = spans.filter((span) => span.name === name);
  assert.equal(matches.length, 1, `${name} in ${spans.map((span) => span.name).join(', ')}`);
  return matches[0]!;
}

test('each request is described the way Langfuse shows a generation', async () => {
  const deck = await readInputDeck('charts');
  const exporter = new MemoryTraceExporter();
  const tracing = await start(exporter);
  await runTraced(deck, tracing);
  await flushTracing();

  const { attributes } = spanNamed(exporter.getFinishedSpans(), 'briefrender.outline');
  assert.equal(attributes['langfuse.observation.type'], 'generation');
  assert.equal(attributes['langfuse.observation.model.name'], defaultPlanSettings(deck).outline.model);
  assert.deepEqual(JSON.parse(String(attributes['langfuse.observation.usage_details'])), { input: 0, output: 0 });
  assert.deepEqual(JSON.parse(String(attributes['langfuse.observation.cost_details'])), { total: 0 });
  assert.equal(attributes['langfuse.observation.metadata.stage'], '"outline"');
  assert.equal(attributes['langfuse.observation.metadata.gateway'], '"free-stand-in"');
  assert.equal(attributes['langfuse.observation.metadata.from_cache'], 'false');
});

test('flushTracing does nothing when nothing was traced, or a second time', async () => {
  assert.equal(await flushTracing(), null);
  assert.equal(await startTracing({}), null);
  assert.equal(await flushTracing(), null);
});

test('traces that cannot be sent give one plain sentence, not an error', async () => {
  const deck = await readInputDeck('charts');
  const refusal = Object.assign(new Error(`Unauthorized ${SECRET_KEY}`), { code: 401 });
  const refusingExporter: SpanExporter = {
    export: (_spans, done) => done({ code: 1, error: refusal }),
    shutdown: async () => {},
  };
  const tracing = await start(refusingExporter);
  await runTraced(deck, tracing);

  assert.equal(
    await flushTracing(),
    'The traces could not be sent to http://localhost:3000 (HTTP 401). The run itself is not affected.',
  );
});

test('a server that never answers holds up the end of the run for a limited time only', async (t) => {
  const silentExporter: SpanExporter = { export: () => {}, shutdown: async () => {} };
  const tracing = await start(silentExporter);
  await tracing.traceGateway(createFreeStandInGateway()).sendText({
    stage: 'annotate',
    label: 'el_1_2',
    model: 'claude-sonnet-5-5',
    maxTokens: 10,
    prompt: 'x',
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const flushing = flushTracing();
  t.mock.timers.tick(10_000);

  assert.equal(
    await flushing,
    'The traces could not be sent to http://localhost:3000 (no answer in time). The run itself is not affected.',
  );
});
