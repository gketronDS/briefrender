// What a recorded story run leaves behind: its trace, and the files of an experiment. The spans stay
// in memory, and only the free stand-in and a fake provider are used.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { JsonTraceSerializer } from '@opentelemetry/otlp-transformer';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-node';
import type { SourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import { flushTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import type { MessagesRequestBody } from '../../orchestrator/gateway/model-gateway.ts';
import { createFakeAnthropicFetch } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import type { FakeAnswer } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import { MemoryTraceExporter } from '../../orchestrator/gateway/testing/memory-trace-exporter.ts';
import { EXAMPLE_REQUEST, exampleMaterial, examplePassage, exampleReply, verdictsFor } from '../../orchestrator/story/testing/example-story.ts';
import { EXPERIMENT_ATTEMPT_FILE, TRACE_WRITTEN_FILE } from './experiment-files.ts';
import { previewStory, proposeStory } from './story-folder.ts';
import type { StoryEnvironment } from './story-folder.ts';
import type { ProposeStoryResult } from './story-results.ts';
import { TRACE_SESSION_FILE } from './trace-session.ts';

const TRACED = { LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' };
const UNTRACED = { DO_NOT_TRACK: '1' };
const PAID = { ANTHROPIC_API_KEY: 'test-key-not-real' };
const EXPERIMENT_ID = '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11';
const REHEARSAL = {
  experiment_id: EXPERIMENT_ID,
  variant: 'candidate',
  case_id: 'bakery:1',
  case_version: 1,
  case_sha256: 'ab'.repeat(32),
  attempt: 1,
  kind: 'rehearsal',
};
const REAL = { ...REHEARSAL, kind: 'real' };

async function sourceFolder(t: TestContext, attempt?: unknown, material: SourceMaterial = exampleMaterial()): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-story-trace-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'source.json'), JSON.stringify(material));
  if (attempt !== undefined) {
    await writeFile(join(folder, EXPERIMENT_ATTEMPT_FILE), typeof attempt === 'string' ? attempt : JSON.stringify(attempt));
  }
  return folder;
}

const refusingFetch: typeof fetch = async () => {
  throw new Error('this test must not send any request');
};

interface TracedResult {
  result: ProposeStoryResult;
  spans: ReadableSpan[];
}

async function standIn(folder: string, env: Record<string, string> = TRACED): Promise<TracedResult> {
  const traceExporter = new MemoryTraceExporter();
  const result = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'stand_in' }, { env: { HOME: folder, ...env }, fetch: refusingFetch, traceExporter });
  await flushTracing();
  return { result, spans: traceExporter.getFinishedSpans() };
}

async function paid(folder: string, more: Partial<StoryEnvironment>, env: Record<string, string> = {}): Promise<TracedResult> {
  const preview = await previewStory(folder, EXAMPLE_REQUEST);
  assert.equal(preview.status, 'ready');
  const digest = preview.status === 'ready' ? preview.digest : '';
  const traceExporter = new MemoryTraceExporter();
  const environment = { env: { HOME: folder, ...TRACED, ...PAID, ...env }, fetch: refusingFetch, traceExporter, ...more };
  const result = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'paid', digest }, environment);
  await flushTracing();
  return { result, spans: traceExporter.getFinishedSpans() };
}

function goodAnswer(body: MessagesRequestBody): FakeAnswer {
  const isCheck = body.messages[0].content[0].text.startsWith('You check the claims');
  const reply = isCheck ? verdictsFor(['title', 's1', 's1_1', 's2', 's2_1']) : exampleReply();
  return { text: JSON.stringify(reply), usage: { input_tokens: 1_000, output_tokens: 200 } };
}

// The run's root, once it is known that every other record is directly under it, in one trace.
function rootOf(spans: ReadableSpan[]): ReadableSpan {
  const roots = spans.filter((span) => span.parentSpanContext === undefined);
  assert.deepEqual(roots.map((span) => span.name), ['briefrender.story']);
  const root = roots[0]!;
  for (const span of spans.filter((other) => other !== root)) {
    assert.equal(span.parentSpanContext?.spanId, root.spanContext().spanId, span.name);
    assert.equal(span.spanContext().traceId, root.spanContext().traceId, span.name);
    // Langfuse shows a record marked so as the start of a trace.
    assert.equal(span.attributes['langfuse.internal.is_app_root'], undefined, span.name);
  }
  return root;
}

const readJson = async (folder: string, name: string) => JSON.parse(await readFile(join(folder, name), 'utf8'));
const statusOf = (span: ReadableSpan) => [span.attributes['langfuse.observation.level'], span.attributes['langfuse.observation.status_message']];
const messageOf = (result: ProposeStoryResult) => (result.status === 'refused' ? result.message : '');

test('a run is one trace: the story with its counts, and each request under it with its prompt version', async (t) => {
  // Too long to be read at once, so that passages are picked first.
  const passages = Array.from({ length: 30 }, (_, index) => examplePassage(`p${index + 1}`, `Loaf ${index} needs two days. ${'We bake bread all day long. '.repeat(130)}`));
  const folder = await sourceFolder(t, undefined, exampleMaterial(passages));
  const { result, spans } = await standIn(folder);
  assert.ok(result.status !== 'refused', JSON.stringify(result));

  const root = rootOf(spans);
  const promptsUsed = new Set(spans.filter((span) => span !== root).map(({ name, attributes }) => `${name} ${attributes['briefrender.prompt_id']} ${attributes['briefrender.prompt_version']}`));
  assert.deepEqual([...promptsUsed].sort(), ['check', 'propose', 'select'].map((stage) => `briefrender.story.${stage} story.${stage} 1`));
  const { session_id } = await readJson(folder, TRACE_SESSION_FILE);
  for (const { attributes } of spans) {
    assert.deepEqual([attributes['langfuse.environment'], attributes['session.id']], ['stand-in', session_id]);
    assert.equal(attributes['langfuse.trace.metadata.experiment_id'], undefined);
  }
  const { story } = result;
  const counts = Object.fromEntries(Object.entries(root.attributes).filter(([name]) => name.startsWith('langfuse.observation.metadata.')));
  assert.deepEqual(counts, {
    'langfuse.observation.metadata.passages': '30',
    'langfuse.observation.metadata.passages_read': String(story.source.passages_read),
    'langfuse.observation.metadata.points': String(story.points.length),
    'langfuse.observation.metadata.statements': String(story.points.flatMap((point) => point.statements).length),
    'langfuse.observation.metadata.dropped': String(story.dropped.length),
    'langfuse.observation.metadata.left_out': String(story.left_out.length),
  });
  assert.ok(!existsSync(join(folder, TRACE_WRITTEN_FILE)));
});

test("an experiment's run carries the labels, uses its session and names its trace", async (t) => {
  for (const attempt of [REHEARSAL, REAL]) {
    const folder = await sourceFolder(t, attempt);
    await writeFile(join(folder, TRACE_WRITTEN_FILE), JSON.stringify({ trace_id: 'c'.repeat(32) }));
    const { result, spans } = attempt === REAL ? await paid(folder, { fetch: createFakeAnthropicFetch(goodAnswer).fetch }) : await standIn(folder);
    assert.equal(result.status, 'proposed', JSON.stringify(result));
    const root = rootOf(spans);
    assert.equal(spans.length, 3);
    for (const { attributes } of spans) {
      assert.deepEqual([attributes['langfuse.environment'], attributes['session.id']], [attempt === REAL ? 'paid' : 'stand-in', EXPERIMENT_ID]);
      for (const [key, value] of Object.entries(attempt)) {
        assert.equal(attributes[`langfuse.trace.metadata.${key}`], JSON.stringify(value));
      }
    }
    assert.deepEqual(await readJson(folder, TRACE_WRITTEN_FILE), { trace_id: root.spanContext().traceId });
    assert.deepEqual(await readJson(folder, TRACE_SESSION_FILE), { session_id: EXPERIMENT_ID });
  }
});

test('an attempt that cannot be used stops the run before anything is sent or written, also unrecorded', async (t) => {
  for (const [attempt, isPaid, sentence] of [
    ['{', false, /^Cannot use the experiment file /],
    ['{', true, /^Cannot use the experiment file /],
    [REAL, false, /marks a real attempt, but this is a run with the free stand-in/],
    [REHEARSAL, true, /marks a rehearsal, but this would be a paid run/],
  ] as const) {
    for (const env of [TRACED, UNTRACED]) {
      const folder = await sourceFolder(t, attempt);
      const { result, spans } = isPaid ? await paid(folder, {}, env) : await standIn(folder, env);
      assert.match(messageOf(result), sentence);
      assert.match(messageOf(result), / Nothing was sent or written\.$/);
      assert.equal(spans.length, 0);
      assert.deepEqual((await readdir(folder)).sort(), [EXPERIMENT_ATTEMPT_FILE, 'source.json']);
    }
  }
  // The price can be looked at before the runner has corrected its file.
  assert.equal((await previewStory(await sourceFolder(t, '{'), EXAMPLE_REQUEST)).status, 'ready');
});

test('an earlier trace file is removed for an unrecorded attempt, stops one when it cannot be, and is left alone otherwise', async (t) => {
  const unrecorded = await sourceFolder(t, REHEARSAL);
  await writeFile(join(unrecorded, TRACE_WRITTEN_FILE), '{}');
  assert.equal((await standIn(unrecorded, UNTRACED)).result.status, 'proposed');
  assert.ok(!existsSync(join(unrecorded, TRACE_WRITTEN_FILE)));

  const blocked = await sourceFolder(t, REHEARSAL);
  await mkdir(join(blocked, TRACE_WRITTEN_FILE));
  const { result, spans } = await standIn(blocked);
  assert.match(messageOf(result), /^Cannot remove [^\n]+trace-written\.json/);
  assert.equal(spans.length, 0);

  const ordinary = await sourceFolder(t);
  await writeFile(join(ordinary, TRACE_WRITTEN_FILE), 'not ours');
  await standIn(ordinary);
  assert.equal(await readFile(join(ordinary, TRACE_WRITTEN_FILE), 'utf8'), 'not ours');
});

test('a run that fails still names its trace, whose root carries the code and no text', async (t) => {
  const unproven = { ...exampleReply(), points: [{ heading: 'Secretzorb', statements: [{ text: 'Secretzorb.', quotes: [{ passage_id: 'p1', quote: 'Secretzorb' }] }] }] };
  for (const [answer, code] of [
    [{ status: 400 }, 'provider_error'],
    [{ text: JSON.stringify(unproven), usage: { input_tokens: 1, output_tokens: 1 } }, 'nothing_supported'],
  ] as const) {
    const folder = await sourceFolder(t, REAL);
    const { result, spans } = await paid(folder, { fetch: createFakeAnthropicFetch(() => answer).fetch });
    assert.equal(result.status, 'refused');
    const root = rootOf(spans);
    assert.deepEqual(statusOf(root), ['ERROR', code]);
    assert.ok(spans.length > 1);
    assert.ok(!sentJson(spans).includes('zorb'));
    assert.deepEqual(await readJson(folder, TRACE_WRITTEN_FILE), { trace_id: root.spanContext().traceId });
  }
});

test('a stopped run keeps its late requests under the root and names its trace', async (t) => {
  const folder = await sourceFolder(t, REAL);
  const controller = new AbortController();
  const traceExporter = new MemoryTraceExporter();
  const { fetch } = createFakeAnthropicFetch((body) => {
    controller.abort();
    return goodAnswer(body);
  });
  const preview = await previewStory(folder, EXAMPLE_REQUEST);
  const digest = preview.status === 'ready' ? preview.digest : '';
  const environment = { env: { HOME: folder, ...TRACED, ...PAID }, fetch, traceExporter, signal: controller.signal };
  const result = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'paid', digest }, environment);
  assert.equal(result.status === 'refused' ? result.code : '', 'stopped');
  // The reply still arrives, and the guard then refuses the next request.
  await new Promise((resolve) => setTimeout(resolve, 50));
  await flushTracing();
  const spans = traceExporter.getFinishedSpans();
  const root = rootOf(spans);
  assert.deepEqual(statusOf(root), ['ERROR', 'stopped']);
  assert.ok(spans.some((span) => span.name === 'briefrender.story.check' && span.attributes['briefrender.outcome'] === 'failed'));
  assert.deepEqual(await readJson(folder, TRACE_WRITTEN_FILE), { trace_id: root.spanContext().traceId });
});

test('an error in this program ends the trace with a code of its own, and the next story is recorded', async (t) => {
  const folder = await sourceFolder(t, REHEARSAL);
  const signal = new AbortController().signal;
  Object.defineProperty(signal, 'aborted', {
    get: () => {
      throw new Error('Secretzorb');
    },
  });
  const traceExporter = new MemoryTraceExporter();
  const environment = { env: { HOME: folder, ...TRACED }, fetch: refusingFetch, traceExporter, signal };
  await assert.rejects(proposeStory(folder, EXAMPLE_REQUEST, { kind: 'stand_in' }, environment), /Secretzorb/);
  await flushTracing();
  const spans = traceExporter.getFinishedSpans();
  const root = rootOf(spans);
  assert.deepEqual(statusOf(root), ['ERROR', 'unexpected_error']);
  assert.ok(!sentJson(spans).includes('zorb'));
  assert.deepEqual(await readJson(folder, TRACE_WRITTEN_FILE), { trace_id: root.spanContext().traceId });
  assert.equal((await standIn(folder)).spans.length, 3);
});

test('an experiment that is not the session of the folder stops the run', async (t) => {
  const folder = await sourceFolder(t, REHEARSAL);
  await writeFile(join(folder, TRACE_SESSION_FILE), JSON.stringify({ session_id: '0b0c8f0e-5a55-4d0e-8a63-6c1f1b7f3a22' }));
  assert.match(messageOf((await standIn(folder)).result), /^The experiment in [^\n]+ is not the session in /);
});

test('a trace storage that can never take the records stops the run', async (t) => {
  const folder = await sourceFolder(t);
  const notAFolder = join(folder, 'source.json');
  const { result } = await standIn(folder, { BRIEFRENDER_TRACE_STORE: notAFolder });
  assert.equal(result.status === 'refused' ? result.code : '', 'not_set_up', JSON.stringify(result));
  assert.deepEqual(await readdir(folder), ['source.json']);
});

test('a second story at the same time goes on unrecorded and leaves the first its trace', async (t) => {
  const folders = [await sourceFolder(t, REHEARSAL), await sourceFolder(t)];
  const traceExporter = new MemoryTraceExporter();
  const results = await Promise.all(
    folders.map((folder) => proposeStory(folder, EXAMPLE_REQUEST, { kind: 'stand_in' }, { env: { HOME: folder, ...TRACED }, fetch: refusingFetch, traceExporter })),
  );
  await flushTracing();
  assert.deepEqual(results.map((result) => result.status), ['proposed', 'proposed']);
  const spans = traceExporter.getFinishedSpans();
  assert.equal(spans.length, 3);
  assert.deepEqual(statusOf(rootOf(spans)), [undefined, undefined]);
  const notes = results.map((result) => (result.status === 'refused' ? '' : result.notes.join('\n')));
  assert.deepEqual(notes.map((note) => note.includes('another story')).sort(), [false, true]);
  // The turn was given back.
  assert.equal((await standIn(folders[1]!)).spans.length, 3);
});

function sentJson(spans: ReadableSpan[]): string {
  return new TextDecoder().decode(JsonTraceSerializer.serializeRequest(spans)).toLowerCase();
}

test("the source's text, the viewer, the outcome and the story are on no record, unless asked for, and then on requests only", async (t) => {
  const quote = 'Passagezorb loaves need two days.';
  const passage = { ...examplePassage('p1', quote), section: ['Sectionzorb'], source: { kind: 'document' as const, name: 'Filezorb.pdf', locator: 'page 1' } };
  const material = { ...exampleMaterial([passage]), title: 'Sourcezorb', gaps: [{ code: 'unreadable', place: 'Gapzorb', reason: 'Reasonzorb' }] };
  const reply = {
    title: 'Titlezorb',
    points: [{ heading: 'Headingzorb', statements: [{ text: 'Statementzorb needs two days.', quotes: [{ passage_id: 'p1', quote }] }] }],
    left_out: [{ topic: 'Topiczorb', reason: 'Whyzorb' }],
  };
  const request = { audience: 'executive', outcome: 'Outcomezorb' };
  for (const content of ['', '1']) {
    const folder = await sourceFolder(t, undefined, material);
    const preview = await previewStory(folder, request);
    const digest = preview.status === 'ready' ? preview.digest : assert.fail(preview.message);
    const { fetch } = createFakeAnthropicFetch((body) => {
      const isCheck = body.messages[0].content[0].text.startsWith('You check the claims');
      return { text: JSON.stringify(isCheck ? verdictsFor(['title', 's1', 's1_1']) : reply), usage: { input_tokens: 1, output_tokens: 1 } };
    });
    const traceExporter = new MemoryTraceExporter();
    const env = { HOME: folder, ...TRACED, ...PAID, BRIEFRENDER_TRACE_CONTENT: content };
    const result = await proposeStory(folder, request, { kind: 'paid', digest }, { env, fetch, traceExporter });
    assert.equal(result.status, 'proposed', JSON.stringify(result));
    await flushTracing();
    const spans = traceExporter.getFinishedSpans();
    const root = rootOf(spans);
    const requests = spans.filter((span) => span !== root);
    assert.doesNotMatch(sentJson([root]), /zorb|executive|client/);
    const words = ['passagezorb', 'sourcezorb', 'outcomezorb', 'titlezorb', 'statementzorb', 'an executive'];
    assert.deepEqual(words.filter((word) => sentJson(requests).includes(word)), content === '1' ? words : []);
    if (content !== '1') assert.doesNotMatch(sentJson(requests), /zorb|executive/);
    assert.ok(!sentJson(spans).includes(folder.toLowerCase()));
  }
});

test('a trace file that cannot be written is said, and the story is made', async (t) => {
  const folder = await sourceFolder(t, REAL);
  const { fetch } = createFakeAnthropicFetch((body) => {
    // A folder that appears in its place during the run makes the write fail.
    mkdirSync(join(folder, TRACE_WRITTEN_FILE), { recursive: true });
    return goodAnswer(body);
  });
  const { result } = await paid(folder, { fetch });
  assert.ok(result.status !== 'refused', JSON.stringify(result));
  assert.match(result.notes.at(-1)!, /^Cannot write [^\n]+trace-written\.json \(E[A-Z]+\)\. The run itself is not affected\.$/);
});
