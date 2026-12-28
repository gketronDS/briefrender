// What a traced evaluation sends: one trace per case, and text only where the case allows it.
// The spans stay in memory, and the tests read the very JSON that would be sent to the server.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { JsonTraceSerializer } from '@opentelemetry/otlp-transformer';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-node';
import { runPlanCommand } from '../../cli/src/plan-command.ts';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import { flushTracing, readTracingSettings, startEvaluationTracing, startTracing } from '../gateway/langfuse-setup.ts';
import { GatewayError } from '../gateway/model-gateway.ts';
import type { ModelGateway } from '../gateway/model-gateway.ts';
import { MemoryTraceExporter } from '../gateway/testing/memory-trace-exporter.ts';
import { deckOfCase } from './case-deck.ts';
import type { EvaluationCase } from './case-schema.ts';
import { loadDataset } from './load-dataset.ts';
import type { Dataset } from './load-dataset.ts';
import { runDataset } from './run-dataset.ts';
import { newRepositoryDatasetFolder, sampleCase, sampleManifest, writeDataset } from './testing/sample-dataset.ts';
import { permissionToRecordText } from './text-permission.ts';

const SESSION_ID = '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11';
const KEYS = { LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' };
const CASE_SPAN = 'briefrender.evaluation_case';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-trace-dataset-'));
const repositoryFolders: string[] = [];
after(async () => {
  for (const folder of [scratch, ...repositoryFolders]) {
    await rm(folder, { recursive: true, force: true });
  }
});

// The cases, read from a dataset in the repository's own folder.
async function loaded(...cases: EvaluationCase[]): Promise<Dataset> {
  const folder = await newRepositoryDatasetFolder();
  repositoryFolders.push(folder);
  return loadedFrom(folder, cases);
}

async function loadedFrom(folder: string, cases: EvaluationCase[]): Promise<Dataset> {
  const files = Object.fromEntries(cases.map((item) => [item.id, item]));
  await writeDataset(folder, sampleManifest(cases.map((item) => item.id)), files);
  const loading = await loadDataset(folder);
  assert.ok(loading.status === 'loaded', JSON.stringify(loading));
  return loading.dataset;
}

// A case whose slide heading, and so its prompts, hold this word.
function caseWithWord(id: string, word: string, kind: EvaluationCase['provenance']['kind']): EvaluationCase {
  const evaluationCase = sampleCase(id);
  evaluationCase.provenance.kind = kind;
  evaluationCase.brief.slides[1]!.heading = `The ${word} crash`;
  return evaluationCase;
}

async function trace(dataset: Dataset, gateway: ModelGateway = createFreeStandInGateway(), env: Record<string, string> = {}) {
  const exporter = new MemoryTraceExporter();
  const tracing = await startEvaluationTracing(readTracingSettings({ ...KEYS, ...env }, { kind: 'on' }), SESSION_ID, exporter);
  assert.ok(tracing !== null);
  const runs = await runDataset(dataset, gateway, tracing);
  assert.equal(await flushTracing(), null);
  const spans = exporter.getFinishedSpans();
  return { runs, spans, json: new TextDecoder().decode(JsonTraceSerializer.serializeRequest(spans)) };
}

function metadataOf(span: ReadableSpan): Record<string, unknown> {
  const prefix = 'langfuse.observation.metadata.';
  const entries = Object.entries(span.attributes).filter(([key]) => key.startsWith(prefix));
  return Object.fromEntries(entries.map(([key, value]) => [key.slice(prefix.length), JSON.parse(String(value))]));
}

test('each case is one trace with the case as its root, and all are in one session and environment', async () => {
  const { spans } = await trace(await loaded(sampleCase('a'), sampleCase('b')));
  const roots = spans.filter((span) => span.parentSpanContext === undefined);
  assert.deepEqual(roots.map((span) => span.name), [CASE_SPAN, CASE_SPAN]);
  assert.equal(new Set(spans.map((span) => span.spanContext().traceId)).size, 2);

  for (const root of roots) {
    const { traceId, spanId } = root.spanContext();
    const ofThisCase = spans.filter((span) => span.spanContext().traceId === traceId);
    const children = ofThisCase.filter((span) => span.parentSpanContext?.spanId === spanId);
    assert.deepEqual(children.map((span) => span.name), ['briefrender.plan']);
    // The case, the graph, its four steps, one outline request and two narrations.
    assert.equal(ofThisCase.length, 9);
  }
  for (const { name, attributes } of spans) {
    assert.equal(attributes['langfuse.environment'], 'evaluation', name);
    assert.equal(attributes['session.id'], SESSION_ID, name);
  }
});

test('the root names the dataset and the case, and says of each check whether it passed', async () => {
  const failing = sampleCase('b');
  failing.version = 7;
  failing.expected.must_mention = [['Nobody says this']];
  failing.expected.needs_human_reader = 'Nobody records this reason';
  const { spans, json } = await trace(await loaded(sampleCase('a'), failing));
  const [first, second] = spans.filter((span) => span.name === CASE_SPAN).map(metadataOf);
  const passedChecks = { plan_valid: true, citations_kept: true, must_cite: true, must_mention: true, must_not_say: true };
  const common = { dataset_id: 'sample-dataset', dataset_version: 3, could_not_run: false, needs_human_reader: false };
  const { duration_in_target: duration, ...rest } = first!;
  assert.equal(typeof duration, 'boolean');
  assert.deepEqual(rest, { ...common, ...passedChecks, case_id: 'a', case_version: 1 });
  assert.deepEqual(second, { ...common, ...passedChecks, duration_in_target: duration, must_mention: false, needs_human_reader: true, case_id: 'b', case_version: 7 });
  // Why a check failed quotes text, so it stays in the results file.
  assert.ok(!json.includes('Nobody says this') && !json.includes('Nobody records this reason'));
});

test('a case that could not run has a trace that says so, with the code and not the message', async () => {
  const undrawable = sampleCase('undrawable');
  undrawable.brief.slides[0]!.heading = '日本';
  const standIn = createFreeStandInGateway();
  const failing: ModelGateway = {
    ...standIn,
    sendJson: async () => {
      throw new GatewayError('provider_error', 'Secret message');
    },
  };
  const { spans, json } = await trace(await loaded(undrawable, sampleCase('a')), failing);
  const roots = spans.filter((span) => span.name === CASE_SPAN);
  const codes = roots.map(({ attributes }) => attributes['langfuse.observation.status_message']);
  assert.deepEqual(codes, ['Error: characters_not_drawable', 'Error: provider_error']);
  for (const root of roots) {
    assert.equal(root.attributes['langfuse.observation.level'], 'ERROR');
    assert.equal(metadataOf(root).could_not_run, true);
    assert.ok(!('plan_valid' in metadataOf(root)));
  }
  assert.ok(!json.includes('Secret message'));
});

test('the plan is the same with and without a trace', async () => {
  const dataset = await loaded(sampleCase('a'));
  const untraced = await runDataset(dataset, createFreeStandInGateway());
  const { runs } = await trace(dataset);
  assert.deepEqual(runs.map((run) => run.outcome), untraced.map((run) => run.outcome));
});

// The input and output of a span. Langfuse's handler gives every step an empty one, '{}'.
function recordedTexts({ attributes }: ReadableSpan): unknown[] {
  const inputAndOutput = [attributes['langfuse.observation.input'], attributes['langfuse.observation.output']];
  return inputAndOutput.filter((text) => text !== undefined && text !== '{}');
}

// ── Text ─────────────────────────────────────────────────────────────────────

test('full prompts and replies of made-up and public cases are recorded without a setting', async () => {
  const texts: string[] = [];
  const standIn = createFreeStandInGateway();
  const recording: ModelGateway = {
    ...standIn,
    async sendJson(request) {
      const reply = await standIn.sendJson(request);
      texts.push(request.prompt, JSON.stringify(reply.value));
      return reply;
    },
  };
  const { spans, json } = await trace(await loaded(caseWithWord('a', 'Zorbmade', 'made_up'), caseWithWord('b', 'Zorbpublic', 'public')), recording);
  assert.deepEqual(spans.flatMap(recordedTexts).toSorted(), texts.toSorted());
  assert.ok(json.includes('Zorbmade') && json.includes('Zorbpublic'));
});

const contentSettings: Record<string, string>[] = [{}, { BRIEFRENDER_TRACE_CONTENT: '1' }];
for (const env of contentSettings) {
  test(`an anonymised case records no text, also beside a made-up one, with ${JSON.stringify(env)}`, async () => {
    const dataset = await loaded(caseWithWord('a', 'Zorbmade', 'made_up'), caseWithWord('b', 'Zorbprivate', 'anonymised'));
    const { spans, json } = await trace(dataset, undefined, env);
    assert.ok(json.includes('Zorbmade'));
    assert.ok(!json.includes('Zorbprivate'));
    const otherRoot = spans.find((span) => span.name === CASE_SPAN && metadataOf(span).case_id === 'b');
    const otherSpans = spans.filter((span) => span.spanContext().traceId === otherRoot?.spanContext().traceId);
    assert.equal(otherSpans.length, 9);
    assert.deepEqual(otherSpans.flatMap(recordedTexts), []);
  });
}

test('a made-up case in a folder of one\'s own records no text, also with the content setting', async () => {
  const dataset = await loadedFrom(join(scratch, 'own-folder'), [caseWithWord('a', 'Zorbpasted', 'made_up')]);
  const { spans, json } = await trace(dataset, undefined, { BRIEFRENDER_TRACE_CONTENT: '1' });
  assert.equal(spans.length, 9);
  assert.ok(!json.includes('Zorbpasted'));
  assert.deepEqual(spans.flatMap(recordedTexts), []);
});

test('a case that says it is made up but did not come through the loader records no text', async () => {
  const { manifest } = await loaded(sampleCase('a'));
  const { json } = await trace({ manifest, cases: [caseWithWord('a', 'Zorbmade', 'made_up')] });
  assert.ok(json.includes(CASE_SPAN) && !json.includes('Zorbmade'));
});

test('a permission of one case opens no other, and neither does something forced in its place', async () => {
  const dataset = await loaded(sampleCase('a'));
  const exporter = new MemoryTraceExporter();
  const tracing = await startEvaluationTracing(readTracingSettings(KEYS, { kind: 'on' }), SESSION_ID, exporter);
  assert.ok(tracing !== null);
  const facts = { datasetId: 'd', datasetVersion: 1, caseId: 'b', caseVersion: 1, needsHumanReader: false };
  for (const forced of [permissionToRecordText(dataset.cases[0]!), true as never, { caseId: 'b' } as never]) {
    const caseTracing = await tracing.traceCase(facts, forced);
    const request = { stage: 'annotate', label: 'x', model: 'claude-haiku-5-5', maxTokens: 1, prompt: 'Zorbprompt' } as const;
    await caseTracing.traceGateway(createFreeStandInGateway()).sendText(request);
    await caseTracing.finish({ status: 'checked', checks: {} });
  }
  await flushTracing();
  const json = JSON.stringify(exporter.getFinishedSpans().map((span) => span.attributes));
  assert.ok(json.includes('annotate') && !json.includes('Zorbprompt'));
});

test('the plan command records no text, even for the deck of a made-up case', async () => {
  const dataset = await loaded(caseWithWord('a', 'Zorbmade', 'made_up'));
  const caseDeck = deckOfCase(dataset.cases[0]!);
  assert.ok(caseDeck.status === 'made');
  const folder = await mkdtemp(join(scratch, 'plan-'));
  await writeFile(join(folder, 'deck.json'), JSON.stringify(caseDeck.deck));

  const traceExporter = new MemoryTraceExporter();
  const silent = { stdout: { write: () => true }, stderr: { write: () => true } };
  const environment = { env: { ...KEYS, HOME: folder }, fetch: async () => assert.fail('nothing may be sent'), traceExporter };
  assert.equal(await runPlanCommand(['plan', folder, '--stand-in'], silent, environment), 0);
  assert.equal(await flushTracing(), null);

  const json = new TextDecoder().decode(JsonTraceSerializer.serializeRequest(traceExporter.getFinishedSpans()));
  assert.ok(json.includes('briefrender.narration') && !json.includes('Zorbmade'));
});

test('a plan run has no way to trace a case, for the compiler', async () => {
  const tracing = await startTracing({ kind: 'off' });
  assert.equal(tracing, null);
  // @ts-expect-error startTracing gives a RunTracing, which has no traceCase.
  void tracing?.traceCase;
  // @ts-expect-error And its facts cannot say that it is an evaluation.
  await startTracing({ kind: 'off' }, undefined, async () => ({ environment: 'evaluation', sessionId: SESSION_ID }));
});

test('a large dataset loses no record to a slow server', async () => {
  const requestsPerCase = 1_000;
  class SlowExporter extends MemoryTraceExporter {
    override export(...[spans, done]: Parameters<MemoryTraceExporter['export']>): void {
      setTimeout(() => super.export(spans, done), 50);
    }
  }
  const exporter = new SlowExporter();
  const tracing = await startEvaluationTracing(readTracingSettings(KEYS, { kind: 'on' }), SESSION_ID, exporter);
  assert.ok(tracing !== null);
  for (const caseId of ['a', 'b', 'c', 'd']) {
    const caseTracing = await tracing.traceCase({ datasetId: 'd', datasetVersion: 1, caseId, caseVersion: 1, needsHumanReader: false }, null);
    const gateway = caseTracing.traceGateway(createFreeStandInGateway());
    for (let sent = 0; sent < requestsPerCase; sent += 1) {
      await gateway.sendText({ stage: 'annotate', label: 'x', model: 'claude-haiku-5-5', maxTokens: 1, prompt: 'x' });
    }
    await caseTracing.finish({ status: 'checked', checks: {} });
  }
  assert.equal(await flushTracing(), null);
  assert.equal(exporter.getFinishedSpans().length, 4 * (requestsPerCase + 1));
});
