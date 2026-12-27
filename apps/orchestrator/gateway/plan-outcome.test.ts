// Adding to the trace of an earlier plan run, with the real Langfuse span processor and the
// spans kept in memory.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDirector } from '../director/director-graph.ts';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import { defaultPlanSettings } from '../director/plan-settings.ts';
import { readInputDeck } from '../director/testing/reference-runs.ts';
import { codeVersion } from './code-version.ts';
import type { PlanTrace, RunFacts } from './langfuse-run.ts';
import { flushTracing, readTracingSettings, startTracing } from './langfuse-setup.ts';
import { MemoryTraceExporter } from './testing/memory-trace-exporter.ts';

const ENV = { LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' };
const DECISION = readTracingSettings(ENV, { kind: 'on' });
const RUN_FACTS: RunFacts = { environment: 'paid', sessionId: '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11' };
const PLAN: PlanTrace = {
  ...RUN_FACTS,
  traceId: '0af7651916cd43dd8448eb211c80319c',
  rootSpanId: 'b7ad6b7169203331',
  prompts: [{ id: 'plan.outline', version: '1.0.0' }, { id: 'plan.narration', version: '2.1.0' }],
};

test('a plan run knows its trace, its root span and each prompt it used once', async () => {
  const deck = await readInputDeck('charts');
  const exporter = new MemoryTraceExporter();
  const tracing = await startTracing(DECISION, exporter, async () => RUN_FACTS);
  assert.ok(tracing !== null);
  assert.equal(tracing.planTrace(), null);
  await runDirector(deck, tracing.traceGateway(createFreeStandInGateway()), defaultPlanSettings(deck), undefined, tracing);
  const plan = tracing.planTrace();
  await flushTracing();

  const root = exporter.getFinishedSpans().find((span) => span.name === 'briefrender.plan');
  assert.ok(root !== undefined && plan !== null);
  assert.deepEqual({ ...plan, prompts: plan.prompts.map(({ id }) => id).sort() }, {
    ...RUN_FACTS,
    traceId: root.spanContext().traceId,
    rootSpanId: root.spanContext().spanId,
    prompts: ['annotate.chart_oneliner', 'plan.narration', 'plan.outline'],
  });
});

test('an outcome joins the trace of the plan run, under its root, with its session, environment and prompt versions', async () => {
  const exporter = new MemoryTraceExporter();
  const tracing = await startTracing(DECISION, exporter, async () => PLAN);
  const facts = { scenes: 3, checker_unmatched_claims: 0, secret: 'a sentence', checker_failures: Number.NaN };
  tracing?.recordOutcome(PLAN, 'briefrender.check', facts);
  assert.equal(await flushTracing(), null);

  const [span, ...others] = exporter.getFinishedSpans();
  assert.ok(span !== undefined);
  assert.equal(others.length, 0);
  assert.equal(span.name, 'briefrender.check');
  assert.equal(span.spanContext().traceId, PLAN.traceId);
  assert.equal(span.parentSpanContext?.spanId, PLAN.rootSpanId);
  const version = await codeVersion();
  // No name outside the list, no value that is not a number, and no claim to be the trace's root.
  // Langfuse's library writes metadata as JSON text.
  assert.deepEqual(span.attributes, {
    'langfuse.environment': 'paid',
    // Left out when this repository's version cannot be known.
    ...(version === null ? {} : { 'langfuse.version': version }),
    'session.id': PLAN.sessionId,
    'langfuse.session.id': PLAN.sessionId,
    'langfuse.observation.type': 'span',
    'langfuse.observation.metadata.scenes': '3',
    'langfuse.observation.metadata.checker_unmatched_claims': '0',
    'langfuse.observation.metadata.plan_outline_version': '"1.0.0"',
    'langfuse.observation.metadata.plan_narration_version': '"2.1.0"',
  });
});
