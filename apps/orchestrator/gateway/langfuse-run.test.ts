// A traced run through the real director graph and the real Langfuse span processor. The
// spans are kept in memory instead of being sent; no test here opens a connection.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-node';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { runDirector } from '../director/director-graph.ts';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import { defaultPlanSettings } from '../director/plan-settings.ts';
import { readInputDeck } from '../director/testing/reference-runs.ts';
import { createLangfuseExporter } from './langfuse-exporter.ts';
import { codeVersion } from './code-version.ts';
import { flushTracing, readTracingSettings, startStoryTracing, startTracing } from './langfuse-setup.ts';
import type { TracingDecision } from './langfuse-setup.ts';
import type { RunTracing, StoryRun } from './langfuse-run.ts';
import { GatewayError } from './model-gateway.ts';
import type { ModelGateway, ModelReply } from './model-gateway.ts';
import { MemoryTraceExporter } from './testing/memory-trace-exporter.ts';

const PUBLIC_KEY = 'public-not-real';
const SECRET_KEY = 'secret-not-real';
const TRACED_ENV = {
  LANGFUSE_BASE_URL: 'http://localhost:3000',
  LANGFUSE_PUBLIC_KEY: PUBLIC_KEY,
  LANGFUSE_SECRET_KEY: SECRET_KEY,
};
const STEP_NAMES = ['annotate', 'outline', 'narrate', 'assemble'];
// The name of each request's span, and the step it is sent from.
const STEP_OF_REQUEST: Record<string, string> = {
  'briefrender.annotate': 'annotate',
  'briefrender.outline': 'outline',
  'briefrender.narration': 'narrate',
};

// These tests are about runs whose person left tracking on.
function decisionFor(env: Record<string, string>): TracingDecision {
  return readTracingSettings(env, { kind: 'on' });
}

async function start(exporter: SpanExporter, extraEnv: Record<string, string> = {}): Promise<RunTracing> {
  const tracing = await startTracing(decisionFor({ ...TRACED_ENV, ...extraEnv }), exporter);
  assert.ok(tracing !== null);
  return tracing;
}

async function startStory(exporter: SpanExporter): Promise<StoryRun> {
  const storyRun = await startStoryTracing(decisionFor(TRACED_ENV), exporter);
  assert.ok(storyRun !== null);
  return storyRun;
}

function runTraced(deck: Deck, tracing: RunTracing, gateway: ModelGateway = createFreeStandInGateway()) {
  return runDirector(deck, tracing.traceGateway(gateway), defaultPlanSettings(deck), undefined, tracing);
}

async function sendOneRequest(tracing: RunTracing): Promise<void> {
  await tracing.traceGateway(createFreeStandInGateway()).sendText({
    stage: 'annotate',
    label: 'el_1_2',
    model: 'claude-sonnet-5-5',
    maxTokens: 10,
    prompt: 'x',
  });
}

function incompleteTrace(lost: number, total: number, reason: string): string {
  if (lost === total) {
    return `The trace of this run could not be sent to http://localhost:3000 (${reason}). The run itself is not affected.`;
  }
  return `The trace of this run is incomplete: ${lost} of its ${total} records could not be sent to http://localhost:3000 (${reason}). The run itself is not affected.`;
}

function spanNamed(spans: ReadableSpan[], name: string): ReadableSpan {
  const matches = spans.filter((span) => span.name === name);
  assert.equal(matches.length, 1, `${name} in ${spans.map((span) => span.name).join(', ')}`);
  return matches[0]!;
}

function everythingIn(spans: ReadableSpan[]): string {
  const parts = spans.map((span) => [span.name, span.attributes, span.status, span.events, span.resource.attributes]);
  return JSON.stringify(parts);
}

// The stand-in, remembering the text of every prompt it was sent and every reply it gave.
function recordingStandIn(): { gateway: ModelGateway; texts: string[] } {
  const texts: string[] = [];
  const inner = createFreeStandInGateway();
  const gateway: ModelGateway = {
    name: inner.name,
    async sendText(request) {
      const reply = await inner.sendText(request);
      texts.push(request.prompt, reply.value);
      return reply;
    },
    async sendJson(request) {
      const reply = await inner.sendJson(request);
      texts.push(request.prompt, JSON.stringify(reply.value));
      return reply;
    },
  };
  return { gateway, texts };
}

// The lines of the texts that turn up in the spans. Only lines long enough that they could
// not be there by chance count.
function linesFoundIn(spans: ReadableSpan[], texts: string[]): string[] {
  const lines = texts.flatMap((text) => text.split('\n')).filter((line) => line.length >= 12);
  assert.ok(lines.length > 0);
  const sent = everythingIn(spans);
  // Written the way the line looks inside a JSON string.
  return lines.filter((line) => sent.includes(JSON.stringify(line).slice(1, -1)));
}

function deckTexts(deck: Deck): string[] {
  return Object.values(deck.elements).map((element) => element.text ?? '');
}

test('a stand-in run is one trace: the graph, its four steps, and each request under its step', async () => {
  const deck = await readInputDeck('charts');
  const exporter = new MemoryTraceExporter();
  const tracing = await start(exporter);

  await runTraced(deck, tracing);
  assert.equal(await flushTracing(), null);

  const spans = exporter.getFinishedSpans();
  const root = spanNamed(spans, 'briefrender.plan');
  assert.equal(root.parentSpanContext, undefined);
  assert.ok(spans.every((span) => span.spanContext().traceId === root.spanContext().traceId));
  for (const name of STEP_NAMES) {
    assert.equal(spanNamed(spans, name).parentSpanContext?.spanId, root.spanContext().spanId, name);
  }

  let requestCount = 0;
  for (const [requestName, stepName] of Object.entries(STEP_OF_REQUEST)) {
    const requests = spans.filter((span) => span.name === requestName);
    const stepSpanId = spanNamed(spans, stepName).spanContext().spanId;
    assert.ok(requests.length > 0, requestName);
    assert.ok(requests.every((span) => span.parentSpanContext?.spanId === stepSpanId), requestName);
    requestCount += requests.length;
  }
  // Nothing else: no request is traced twice, and LangGraph's hidden bookkeeping is left out.
  assert.equal(spans.length, 1 + STEP_NAMES.length + requestCount);
});

test('the traces name the program, not the path Node was started from', async () => {
  const exporter = new MemoryTraceExporter();
  const tracing = await start(exporter);
  await sendOneRequest(tracing);
  await flushTracing();

  const { attributes } = exporter.getFinishedSpans()[0]!.resource;
  assert.equal(attributes['service.name'], 'briefrender');
  assert.ok(!JSON.stringify(attributes).includes(process.execPath));
});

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

// The metadata Langfuse would show for a span, without LangGraph's own labels.
function metadataOf(span: ReadableSpan): Record<string, unknown> {
  const prefix = 'langfuse.observation.metadata.';
  const entries = Object.entries(span.attributes)
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, value]) => [key.slice(prefix.length), JSON.parse(String(value))] as const)
    .filter(([name]) => !name.startsWith('langgraph_') && !name.startsWith('checkpoint_') && name !== 'tags' && name !== 'ls_integration');
  return Object.fromEntries(entries);
}

// The stand-in, except that one scene's first narration, or every one, cites an unknown span.
function standInCitingUnknownSpan(sceneId: string, alsoInRetry: boolean): ModelGateway {
  const inner = createFreeStandInGateway();
  return {
    ...inner,
    async sendJson(request) {
      const reply = await inner.sendJson(request);
      const isWrong = request.label === sceneId || (alsoInRetry && request.label === `${sceneId} retry`);
      if (isWrong) {
        const wrongReply = { sentences: [{ text: 'Secret narration', evidence_refs: ['Secret evidence id'] }] };
        return { ...reply, value: request.schema.parse(wrongReply) };
      }
      return reply;
    },
  };
}

test('each step carries its own counts, as numbers', async () => {
  const deck = await readInputDeck('charts');
  const exporter = new MemoryTraceExporter();
  const tracing = await start(exporter);
  const plan = await runTraced(deck, tracing, standInCitingUnknownSpan('scn_02', true));
  await flushTracing();

  const spans = exporter.getFinishedSpans();
  const annotate = metadataOf(spanNamed(spans, 'annotate'));
  assert.deepEqual(annotate, { units: 3, elements: 8, annotated_elements: 8, featurable_elements: 7 });
  assert.deepEqual(Object.keys(metadataOf(spanNamed(spans, 'outline'))), ['scenes', 'dropped_units', 'featured_elements', 'requested_scenes']);
  const narrate = metadataOf(spanNamed(spans, 'narrate'));
  assert.equal(narrate.retried_scenes, 1);
  assert.equal(narrate.scenes_with_dropped_citations, 1);
  assert.deepEqual(metadataOf(spanNamed(spans, 'assemble')), {
    scenes: plan.scenes.length,
    total_duration_seconds: plan.total_duration,
    notes: 1,
  });
  assert.deepEqual(metadataOf(spanNamed(spans, 'briefrender.plan')), {});
});

test('each request says which prompt it used, in which version', async () => {
  const deck = await readInputDeck('basic-shapes');
  const chartsDeck = await readInputDeck('charts');
  const exporter = new MemoryTraceExporter();
  const tracing = await start(exporter);
  await runTraced(deck, tracing);
  await runTraced(chartsDeck, tracing, standInCitingUnknownSpan('scn_01', false));
  await flushTracing();

  const requests = exporter.getFinishedSpans().filter((span) => span.name in STEP_OF_REQUEST);
  const promptOf = (span: ReadableSpan) => {
    const { prompt_id: id, prompt_version: version } = metadataOf(span);
    return `${span.name} ${id} ${version}`;
  };
  assert.deepEqual([...new Set(requests.map(promptOf))].toSorted(), [
    'briefrender.annotate annotate.chart_oneliner 1',
    'briefrender.annotate annotate.table_summary 1',
    'briefrender.narration plan.narration 1.1.0',
    'briefrender.outline plan.outline 1.1.0',
  ]);
  assert.ok(requests.some((span) => metadataOf(span).label === 'scn_01 retry'));
});

const RUN_FACTS = { environment: 'stand-in', sessionId: '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11' } as const;

for (const ending of ['done', 'failed', 'interrupted']) {
  test(`every span of a run that was ${ending} carries the environment, the session and the code's version`, async () => {
    const deck = await readInputDeck('charts');
    const exporter = new MemoryTraceExporter();
    const tracing = await startTracing(decisionFor(TRACED_ENV), exporter, async () => RUN_FACTS);
    assert.ok(tracing !== null);
    let outlineAsked = () => {};
    const outlineWasAsked = new Promise<void>((resolve) => (outlineAsked = resolve));
    const gateway: ModelGateway = {
      ...createFreeStandInGateway(),
      sendJson<T>(): Promise<ModelReply<T>> {
        outlineAsked();
        return ending === 'failed' ? Promise.reject(new GatewayError('provider_error', 'No')) : new Promise(() => {});
      },
    };
    const run = runTraced(deck, tracing, ending === 'done' ? undefined : gateway).catch(() => {});
    await (ending === 'interrupted' ? outlineWasAsked : run);
    await flushTracing();

    const spans = exporter.getFinishedSpans();
    // Undefined where this repository's version cannot be known.
    const version = (await codeVersion()) ?? undefined;
    assert.ok(spans.length > STEP_NAMES.length);
    for (const { name, attributes } of spans) {
      assert.equal(attributes['langfuse.environment'], RUN_FACTS.environment, name);
      assert.equal(attributes['session.id'], RUN_FACTS.sessionId, name);
      assert.equal(attributes['langfuse.version'], version, name);
      assert.equal(attributes['langfuse.session.id'], RUN_FACTS.sessionId, name);
    }
  });
}

const STORY_REQUEST = { stage: 'story.select', label: 'part 1', model: 'claude-haiku-5-5', maxTokens: 10, prompt: 'x' } as const;

// Every span of a story, once it is known that all of them are directly under its root.
function storyRootOf(spans: ReadableSpan[]): ReadableSpan {
  const root = spanNamed(spans, 'briefrender.story');
  for (const span of spans.filter((other) => other !== root)) {
    assert.equal(span.parentSpanContext?.spanId, root.spanContext().spanId);
    assert.equal(span.spanContext().traceId, root.spanContext().traceId);
    assert.equal(span.attributes['langfuse.internal.is_app_root'], undefined);
  }
  assert.equal(root.attributes['langfuse.internal.is_app_root'], true);
  return root;
}

test("a story's requests are all under its root, also at the same time and after the root has ended", async () => {
  const exporter = new MemoryTraceExporter();
  const storyRun = await startStory(exporter);
  const story = storyRun.traceStory();
  const release: (() => void)[] = [];
  const slowGateway: ModelGateway = {
    ...createFreeStandInGateway(),
    async sendText() {
      await new Promise<void>((resolve) => release.push(resolve));
      throw new GatewayError('provider_error', 'Secret message');
    },
  };
  const gateway = story.traceGateway(slowGateway);
  const send = (label: string) => gateway.sendText({ ...STORY_REQUEST, label }).catch(() => {});
  const together = [send('part 1'), send('part 2')];
  // The later one ends first.
  release[1]!();
  await together[1];
  story.finish({ status: 'failed', code: 'stopped' });
  const afterwards = send('part 3');
  release.forEach((end) => end());
  await Promise.all([...together, afterwards]);
  assert.equal(await storyRun.finish(), null);

  const spans = exporter.getFinishedSpans();
  storyRootOf(spans);
  assert.equal(spans.length, 4);
  assert.ok(!everythingIn(spans).includes('Secret'));
});

test('a request that a stopped story sends while its records are leaving is not counted as lost', async () => {
  let confirmArrival = () => {};
  class SlowExporter extends MemoryTraceExporter {
    override export(...[spans, done]: Parameters<SpanExporter['export']>): void {
      super.export(spans, () => {});
      confirmArrival = () => done({ code: 0 });
    }
  }
  const storyRun = await startStory(new SlowExporter());
  const story = storyRun.traceStory();
  const gateway = story.traceGateway(createFreeStandInGateway());
  story.finish({ status: 'failed', code: 'stopped' });
  const finishing = storyRun.finish();
  await new Promise(setImmediate);
  await gateway.sendText(STORY_REQUEST);
  confirmArrival();
  assert.equal(await finishing, null);
});

test('a story that starts and ends during a plan run leaves the plan its whole trace, and has its own', async () => {
  const deck = await readInputDeck('charts');
  const planExporter = new MemoryTraceExporter();
  const storyExporter = new MemoryTraceExporter();
  const planTracing = await start(planExporter);
  const standIn = createFreeStandInGateway();
  let storiesTold = 0;
  async function tellStory(): Promise<void> {
    storiesTold += 1;
    const storyRun = await startStory(storyExporter);
    const story = storyRun.traceStory();
    await story.traceGateway(createFreeStandInGateway()).sendText(STORY_REQUEST);
    story.finish({ status: 'failed', code: 'stopped' });
    assert.equal(await storyRun.finish(), null);
  }
  // The outline is asked for in the second of the plan's four steps.
  const gateway: ModelGateway = {
    ...standIn,
    async sendJson(request) {
      if (storiesTold === 0) await tellStory();
      return standIn.sendJson(request);
    },
  };
  await runTraced(deck, planTracing, gateway);
  assert.equal(await flushTracing(), null);

  const planSpans = planExporter.getFinishedSpans();
  const plan = spanNamed(planSpans, 'briefrender.plan');
  for (const step of STEP_NAMES) {
    assert.equal(spanNamed(planSpans, step).parentSpanContext?.spanId, plan.spanContext().spanId, step);
  }
  assert.deepEqual([...new Set(planSpans.map((span) => span.spanContext().traceId))], [plan.spanContext().traceId]);
  assert.ok(planSpans.every((span) => span.attributes['langfuse.observation.level'] === undefined));
  assert.equal(storyExporter.getFinishedSpans().length, 2);
  storyRootOf(storyExporter.getFinishedSpans());
});

const EXPERIMENT_ATTEMPT = {
  experiment_id: RUN_FACTS.sessionId,
  variant: 'candidate',
  case_id: 'charts:3',
  case_version: 2,
  case_sha256: 'ab'.repeat(32),
  attempt: 7,
  kind: 'rehearsal',
} as const;

test("every span of an experiment's run carries its labels as metadata of the trace, and other runs carry none", async () => {
  const deck = await readInputDeck('charts');
  const labelsSeen: string[] = [];
  for (const facts of [{ ...RUN_FACTS, experimentAttempt: EXPERIMENT_ATTEMPT }, RUN_FACTS]) {
    const exporter = new MemoryTraceExporter();
    const tracing = await startTracing(decisionFor(TRACED_ENV), exporter, async () => facts);
    assert.ok(tracing !== null);
    await runTraced(deck, tracing);
    await flushTracing();
    const labelsOfSpans = exporter.getFinishedSpans().map(({ attributes }) => {
      const labels = Object.entries(attributes).filter(([name]) => /^langfuse\.trace\.metadata\..*(experiment|variant|case|attempt|kind)/.test(name));
      return JSON.stringify(Object.fromEntries(labels.sort()));
    });
    assert.ok(labelsOfSpans.length > STEP_NAMES.length);
    // One entry, because no span differs from the others.
    labelsSeen.push(...new Set(labelsOfSpans));
  }
  // Langfuse's library writes metadata as JSON text, so a text keeps its quotes.
  const expected = Object.entries(EXPERIMENT_ATTEMPT).map(([key, value]) => [`langfuse.trace.metadata.${key}`, JSON.stringify(value)]);
  assert.deepEqual(labelsSeen, [JSON.stringify(Object.fromEntries(expected.sort())), '{}']);
});

test('facts that cannot be recorded do not fail the run', async () => {
  const deck = await readInputDeck('charts');
  const brokenTracing = {
    callbacks: [],
    recordStepFacts() {
      throw new Error('broken');
    },
  };
  const settings = defaultPlanSettings(deck);
  const plan = await runDirector(deck, createFreeStandInGateway(), settings, undefined, brokenTracing);
  assert.deepEqual(plan, await runDirector(deck, createFreeStandInGateway(), settings));
});

for (const deckName of ['charts', 'basic-shapes'] as const) {
  test(`${deckName}: without content capture no deck text, prompt or reply is in any span`, async () => {
    const deck = await readInputDeck(deckName);
    const exporter = new MemoryTraceExporter();
    const tracing = await start(exporter);
    const { gateway, texts } = recordingStandIn();
    assert.equal(tracing.startLine, 'Tracing this run to http://localhost:3000 (prompt and reply text are not included). To turn tracking off, run: npm run cli -- tracking off');

    await runTraced(deck, tracing, gateway);
    await flushTracing();

    const spans = exporter.getFinishedSpans();
    assert.ok(spans.length > 0);
    assert.deepEqual(linesFoundIn(spans, [...deckTexts(deck), ...texts]), []);
    const sent = everythingIn(spans);
    assert.ok(!sent.includes(PUBLIC_KEY) && !sent.includes(SECRET_KEY));
  });

  test(`${deckName}: with content capture each request carries its prompt and reply, and the steps still carry none`, async () => {
    const deck = await readInputDeck(deckName);
    const exporter = new MemoryTraceExporter();
    const tracing = await start(exporter, { BRIEFRENDER_TRACE_CONTENT: '1' });
    const { gateway, texts } = recordingStandIn();
    assert.equal(tracing.startLine, 'Tracing this run to http://localhost:3000 (prompt and reply text are included). To turn tracking off, run: npm run cli -- tracking off');

    await runTraced(deck, tracing, gateway);
    await flushTracing();

    const isRequest = (span: ReadableSpan) => span.name in STEP_OF_REQUEST;
    const requests = exporter.getFinishedSpans().filter(isRequest);
    const steps = exporter.getFinishedSpans().filter((span) => !isRequest(span));
    const inputsAndOutputs = requests.flatMap(({ attributes }) => [
      attributes['langfuse.observation.input'],
      attributes['langfuse.observation.output'],
    ]);
    assert.deepEqual(inputsAndOutputs.toSorted(), texts.toSorted());
    assert.equal(steps.length, 1 + STEP_NAMES.length);
    assert.deepEqual(linesFoundIn(steps, [...deckTexts(deck), ...texts]), []);
  });
}

test('a failed step is traced with its code, never the error message', async () => {
  const deck = await readInputDeck('charts');
  const exporter = new MemoryTraceExporter();
  const tracing = await start(exporter);
  const failingGateway: ModelGateway = {
    ...createFreeStandInGateway(),
    async sendJson<T>(): Promise<ModelReply<T>> {
      throw new GatewayError('provider_error', 'Secret message');
    },
  };

  await assert.rejects(runTraced(deck, tracing, failingGateway), /Secret message/);
  await flushTracing();

  const spans = exporter.getFinishedSpans();
  for (const name of ['briefrender.outline', 'outline', 'briefrender.plan']) {
    const { attributes } = spanNamed(spans, name);
    assert.equal(attributes['langfuse.observation.level'], 'ERROR', name);
    assert.match(String(attributes['langfuse.observation.status_message']), /provider_error$/, name);
  }
  assert.ok(!everythingIn(spans).includes('Secret'));
});

test('flushTracing sends the spans of a run that was interrupted, marked as unfinished', async () => {
  const deck = await readInputDeck('charts');
  const exporter = new MemoryTraceExporter();
  const tracing = await start(exporter);
  // The outline request never gets its reply, as when Ctrl-C arrives while it is waiting.
  let outlineAsked = () => {};
  const waitingForOutline = new Promise<void>((resolve) => (outlineAsked = resolve));
  const silentGateway: ModelGateway = {
    ...createFreeStandInGateway(),
    sendJson<T>(): Promise<ModelReply<T>> {
      outlineAsked();
      return new Promise(() => {});
    },
  };
  void runTraced(deck, tracing, silentGateway);
  await waitingForOutline;

  assert.equal(await flushTracing(), null);

  const spans = exporter.getFinishedSpans();
  for (const name of ['briefrender.outline', 'outline', 'briefrender.plan']) {
    const { attributes } = spanNamed(spans, name);
    assert.equal(attributes['langfuse.observation.level'], 'WARNING', name);
    assert.equal(attributes['langfuse.observation.status_message'], 'The run ended before this finished.', name);
  }
  assert.equal(spanNamed(spans, 'annotate').attributes['langfuse.observation.level'], undefined);
  assert.ok(exporter.isShutDown);
});

test('flushTracing does nothing when nothing was traced, or a second time', async () => {
  assert.equal(await flushTracing(), null);
  assert.equal(await startTracing(decisionFor({})), null);
  assert.equal(await flushTracing(), null);
});

test('traces that cannot be sent give one plain sentence, not an error', async () => {
  const refusal = Object.assign(new Error(`Unauthorized ${SECRET_KEY}`), { code: 401 });
  const refusingExporter: SpanExporter = {
    export: (_spans, done) => done({ code: 1, error: refusal }),
    shutdown: async () => {},
  };
  const tracing = await start(refusingExporter);
  await sendOneRequest(tracing);

  assert.equal(await flushTracing(), incompleteTrace(1, 1, 'HTTP 401'));
});

test('a server that never answers holds up the end of the run for a limited time only', async (t) => {
  const silentExporter: SpanExporter = { export: () => {}, shutdown: async () => {} };
  const tracing = await start(silentExporter);
  await sendOneRequest(tracing);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const flushing = flushTracing();
  t.mock.timers.tick(10_000);

  assert.equal(await flushing, incompleteTrace(1, 1, 'no answer in time'));
});

test('a batch lost in the middle of a run is reported at the end, with how much was lost', async (t) => {
  const answers = [{ code: 1, error: Object.assign(new Error('busy'), { code: 503 }) }, { code: 0 }];
  const batchSizes: number[] = [];
  const exporter: SpanExporter = {
    export(spans, done) {
      batchSizes.push(spans.length);
      done(answers.shift()!);
    },
    shutdown: async () => {},
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tracing = await start(exporter);

  await sendOneRequest(tracing);
  await sendOneRequest(tracing);
  await new Promise(setImmediate);
  // The time after which waiting spans are sent while the run goes on.
  t.mock.timers.tick(5_000);
  await new Promise(setImmediate);
  await sendOneRequest(tracing);

  assert.equal(await flushTracing(), incompleteTrace(2, 3, 'HTTP 503'));
  assert.deepEqual(batchSizes, [2, 1]);
});

const TRACED_RUN_SCRIPT = fileURLToPath(new URL('./testing/traced-stand-in-run.ts', import.meta.url));
// Far more than a healthy run needs; reached only when the process hangs.
const CHILD_LIMIT_MS = 20_000;

interface ChildSpan {
  name: string;
  attributes: Record<string, unknown>;
}

// Runs the stand-in, traced, in a process with these extra variables, and returns the spans
// it delivered. Fails when the process does not end in time or reports a problem.
function spansDeliveredWith(variables: Record<string, string>): ChildSpan[] {
  const env = { PATH: process.env.PATH, ...TRACED_ENV, ...variables };
  const child = spawnSync(process.execPath, [TRACED_RUN_SCRIPT], {
    env,
    timeout: CHILD_LIMIT_MS,
    killSignal: 'SIGKILL',
    encoding: 'utf8',
  });
  assert.equal(child.signal, null, `the run did not end in time with ${JSON.stringify(variables)}`);
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout) as { problem: string | null; spans: ChildSpan[] };
  assert.equal(result.problem, null);
  return result.spans;
}

// The graph, its four steps, and the charts deck's 11 requests.
const CHARTS_SPAN_COUNT = 16;

for (const [name, value] of [
  ['LANGFUSE_FLUSH_AT', '0'],
  ['LANGFUSE_FLUSH_AT', '-1'],
  ['LANGFUSE_FLUSH_AT', 'abc'],
  ['OTEL_BSP_MAX_EXPORT_BATCH_SIZE', '0'],
  ['OTEL_BSP_MAX_EXPORT_BATCH_SIZE', '-1'],
  ['OTEL_BSP_MAX_QUEUE_SIZE', '0'],
  ['OTEL_BSP_EXPORT_TIMEOUT', '1'],
] as const) {
  test(`${name}=${value} neither holds up the end of a run nor loses its spans`, () => {
    assert.equal(spansDeliveredWith({ [name]: value }).length, CHARTS_SPAN_COUNT);
  });
}

for (const sampler of ['always_off', 'parentbased_always_off', 'traceidratio']) {
  test(`OTEL_TRACES_SAMPLER=${sampler} does not switch a traced run off`, () => {
    const spans = spansDeliveredWith({ OTEL_TRACES_SAMPLER: sampler, OTEL_TRACES_SAMPLER_ARG: '0' });
    assert.equal(spans.length, CHARTS_SPAN_COUNT);
  });
}

test('the span limits in the environment do not cut attributes off', () => {
  const requestAttributes = (variables: Record<string, string>) => {
    const outline = spansDeliveredWith(variables).find((span) => span.name === 'briefrender.outline');
    return outline?.attributes;
  };
  const complete = requestAttributes({});
  assert.equal(complete?.['briefrender.outcome'], 'ok');

  const limits = { OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT: '1', OTEL_SPAN_ATTRIBUTE_VALUE_LENGTH_LIMIT: '3' };
  assert.deepEqual(requestAttributes(limits), complete);
  const generalLimits = { OTEL_ATTRIBUTE_COUNT_LIMIT: '1', OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT: '3' };
  assert.deepEqual(requestAttributes(generalLimits), complete);
});

// What the fake server does with each request: answer with this status, or fail with this
// network error code before any answer.
// The body is what a server that took everything answers, unless another one is given.
type FakeServer = { status: number; body?: string } | { networkError: string };

// Stands in for http.request, the one call the real exporter sends with, so that no
// connection is opened. Returns the headers of every request made.
function fakeHttp(t: TestContext, server: FakeServer): Record<string, string>[] {
  const headersSeen: Record<string, string>[] = [];
  const fakeRequest = (_url: URL, options: http.RequestOptions, onResponse: (response: unknown) => void) => {
    headersSeen.push({ ...(options.headers as Record<string, string>) });
    const request = Object.assign(new PassThrough(), { setTimeout: () => {}, setHeader: () => {} });
    request.resume();
    request.on('end', () => {
      if ('networkError' in server) {
        request.emit('error', Object.assign(new Error('fake'), { code: server.networkError }));
        return;
      }
      onResponse(Object.assign(Readable.from([Buffer.from(server.body ?? '{}')]), { statusCode: server.status, headers: {} }));
    });
    return request;
  };
  const requestMock = t.mock.method(http, 'request', fakeRequest as never);
  // The exporter gets `request` through import('http'), which sees a replaced function only
  // after this call.
  syncBuiltinESMExports();
  t.after(() => {
    requestMock.mock.restore();
    syncBuiltinESMExports();
  });
  return headersSeen;
}

// Traces one request with the real exporter and returns what flushTracing says.
async function flushOneRequest(env: Record<string, string> = TRACED_ENV): Promise<string | null> {
  const tracing = await startTracing(decisionFor(env));
  assert.ok(tracing !== null);
  await sendOneRequest(tracing);
  return flushTracing();
}

test("another collector's settings neither drop the traces nor add headers to them", async (t) => {
  const variables = {
    LANGFUSE_OTEL_MAX_BATCH_SIZE_BYTES: '1',
    OTEL_EXPORTER_OTLP_HEADERS: 'x-other-service-key=not-real',
    OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'x-other-traces-key=not-real',
  };
  const headersSeen = fakeHttp(t, { status: 200 });
  Object.assign(process.env, variables);
  try {
    assert.equal(await flushOneRequest(), null);
    // The variables are back once tracing has started.
    for (const [name, value] of Object.entries(variables)) {
      assert.equal(process.env[name], value);
    }
  } finally {
    for (const name of Object.keys(variables)) {
      delete process.env[name];
    }
  }

  assert.equal(headersSeen.length, 1);
  const headers = headersSeen[0]!;
  const headerNames = Object.keys(headers);
  assert.equal(headers.Authorization, `Basic ${Buffer.from(`${PUBLIC_KEY}:${SECRET_KEY}`).toString('base64')}`);
  assert.equal(headers['x-langfuse-ingestion-version'], '4');
  assert.deepEqual(headerNames.filter((name) => name.startsWith('x-other')), []);
});

for (const { server, reason } of [
  { server: { networkError: 'ECONNREFUSED' }, reason: 'the server could not be reached' },
  // Reached, but it did not take the batch.
  { server: { status: 503 }, reason: 'the batch could not be delivered' },
  { server: { status: 401 }, reason: 'HTTP 401' },
]) {
  test(`a delivery that ends in ${JSON.stringify(server)} is reported as: ${reason}`, async (t) => {
    fakeHttp(t, server);
    assert.equal(await flushOneRequest(), incompleteTrace(1, 1, reason));
  });
}

// Every answer here has status 200, which alone does not mean that anything was recorded.
for (const { name, body, lost, reason } of [
  { name: 'two records rejected', body: '{"partialSuccess":{"rejectedSpans":2}}', lost: 2, reason: 'the server rejected them' },
  // OTLP writes a 64-bit number as text.
  { name: 'a count written as text', body: '{"partialSuccess":{"rejectedSpans":"2"}}', lost: 2, reason: 'the server rejected them' },
  { name: 'more rejected than were sent', body: '{"partialSuccess":{"rejectedSpans":99}}', lost: 3, reason: 'the server rejected them' },
  { name: 'a count that makes no sense', body: '{"partialSuccess":{"rejectedSpans":-1}}', lost: 3, reason: 'the server rejected them' },
  { name: 'a web page', body: '<!doctype html><p>Another program</p>', lost: 3, reason: 'the answer was not one a Langfuse server gives' },
  { name: 'JSON that is not an object', body: '"ok"', lost: 3, reason: 'the answer was not one a Langfuse server gives' },
  { name: 'a list', body: '[]', lost: 3, reason: 'the answer was not one a Langfuse server gives' },
  { name: 'nothing', body: '', lost: 3, reason: 'the answer was not one a Langfuse server gives' },
]) {
  test(`a server that answers 200 with ${name} is not taken to have recorded everything`, async (t) => {
    fakeHttp(t, { status: 200, body });
    const tracing = await startTracing(decisionFor(TRACED_ENV));
    assert.ok(tracing !== null);
    for (let sent = 0; sent < 3; sent += 1) {
      await sendOneRequest(tracing);
    }
    assert.equal(await flushTracing(), incompleteTrace(lost, 3, reason));
  });
}

test('when only some records of a voice run are kept, its cost is said to be incomplete', async (t) => {
  fakeHttp(t, { status: 200, body: '{"partialSuccess":{"rejectedSpans":1}}' });
  const tracing = await startTracing(decisionFor(TRACED_ENV));
  const [start, end] = [new Date(0), new Date(1000)];
  const request = { outcome: 'saved', characters: 10, reportedCharacterCost: null, sentAt: start, endedAt: end } as const;
  tracing?.recordVoice(null, { outcome: 'ok', model: 'eleven_v3', usdPer1000Characters: 0.08, approvedRequests: 1, startedAt: start, endedAt: end, requests: [request] });
  assert.equal(
    await flushTracing(),
    'The cost of this voice run is incomplete in the trace: 1 of its 2 records could not be sent to http://localhost:3000 (the server rejected them). The voice run itself is not affected.',
  );
});

for (const body of [
  // The shape of Langfuse's own answer: the job it queued.
  '{"name":"otel-ingestion-job","data":{"payload":{}},"id":"1"}',
  '{"partialSuccess":{}}',
  // A warning only: everything was accepted.
  '{"partialSuccess":{"rejectedSpans":0,"errorMessage":"a warning"}}',
]) {
  test(`the answer ${body} means that everything arrived`, async (t) => {
    fakeHttp(t, { status: 200, body });
    assert.equal(await flushOneRequest(), null);
  });
}

test('when two batches are on their way at once, each gets its own answer', async (t) => {
  const bodies = ['{}', '{"partialSuccess":{"rejectedSpans":1}}', '{}'];
  const server = {
    status: 200,
    get body() {
      return bodies.shift()!;
    },
  };
  fakeHttp(t, server);
  const settings = { baseUrl: 'http://localhost:3000', publicKey: PUBLIC_KEY, secretKey: SECRET_KEY, includeContent: false };
  const exporter = createLangfuseExporter(settings);
  const sendBatch = () => new Promise<number>((resolve) => exporter.export([], (result) => resolve(result.code)));
  // An empty batch has nothing to reject, so only the code says whose answer it was.
  assert.deepEqual(await Promise.all([sendBatch(), sendBatch(), sendBatch()]), [0, 1, 0]);
});

// The certificate settings of the connection a traced run makes to an https server.
async function certificatesUsed(t: TestContext): Promise<unknown[]> {
  const agents: https.Agent[] = [];
  const refuseConnection = (_url: URL, options: https.RequestOptions) => {
    agents.push(options.agent as https.Agent);
    const request = Object.assign(new PassThrough(), { setTimeout: () => {} });
    request.resume();
    request.on('end', () => request.emit('error', Object.assign(new Error('fake'), { code: 'EPIPE' })));
    return request;
  };
  const requestMock = t.mock.method(https, 'request', refuseConnection as never);
  syncBuiltinESMExports();
  t.after(() => {
    requestMock.mock.restore();
    syncBuiltinESMExports();
  });
  await flushOneRequest({ ...TRACED_ENV, LANGFUSE_BASE_URL: 'https://langfuse.example.com' });
  assert.ok(agents.length > 0);
  const { ca, cert, key } = agents[0]!.options;
  return [ca, cert, key];
}

for (const signal of ['', 'TRACES_']) {
  test(`another collector's OTEL_EXPORTER_OTLP_${signal}… certificates are not used for an https server`, async (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'briefrender-certificates-'));
    t.after(() => rmSync(folder, { recursive: true }));
    const file = join(folder, 'other-service.pem');
    writeFileSync(file, 'not a certificate');
    const names = ['CERTIFICATE', 'CLIENT_CERTIFICATE', 'CLIENT_KEY'].map((name) => `OTEL_EXPORTER_OTLP_${signal}${name}`);
    for (const name of names) {
      process.env[name] = file;
    }
    t.after(() => names.forEach((name) => delete process.env[name]));

    assert.deepEqual(await certificatesUsed(t), [undefined, undefined, undefined]);
  });
}
