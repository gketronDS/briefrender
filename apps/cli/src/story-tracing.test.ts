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
import { flushTracing, readTracingSettings, startTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import type { MessagesRequestBody } from '../../orchestrator/gateway/model-gateway.ts';
import { createFakeAnthropicFetch } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import type { FakeAnswer } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import { MemoryTraceExporter } from '../../orchestrator/gateway/testing/memory-trace-exporter.ts';
import { EXAMPLE_REQUEST, exampleMaterial, examplePassage, exampleReply, verdictsFor } from '../../orchestrator/story/testing/example-story.ts';
import type { TraceStore } from '../../orchestrator/trace-store/trace-store.ts';
import { recordInTurn } from '../../script-editor/voice-traces.ts';
import { EXPERIMENT_ATTEMPT_FILE, TRACE_WRITTEN_FILE } from './experiment-files.ts';
import { previewStory, proposeStory } from './story-folder.ts';
import type { StoryEnvironment } from './story-folder.ts';
import type { ProposeStoryResult } from './story-results.ts';
import { startStoryRecording } from './story-tracing.ts';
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
  return { result, spans: traceExporter.getFinishedSpans() };
}

async function digestOf(folder: string): Promise<string> {
  const preview = await previewStory(folder, EXAMPLE_REQUEST);
  return preview.status === 'ready' ? preview.digest : assert.fail(preview.message);
}

async function paid(folder: string, more: Partial<StoryEnvironment>, env: Record<string, string> = {}): Promise<TracedResult> {
  const digest = await digestOf(folder);
  const traceExporter = new MemoryTraceExporter();
  const environment = { env: { HOME: folder, ...TRACED, ...PAID, ...env }, fetch: refusingFetch, traceExporter, ...more };
  const result = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'paid', digest }, environment);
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

test('a stopped run marks the request under way as unfinished and names its trace', async (t) => {
  const folder = await sourceFolder(t, REAL);
  const controller = new AbortController();
  const traceExporter = new MemoryTraceExporter();
  // The answer is still to come, as when Ctrl-C arrives while the model writes.
  let answerAtLast = () => {};
  const { fetch: answerNow } = createFakeAnthropicFetch(goodAnswer);
  const fetch: typeof globalThis.fetch = async (...given) => {
    controller.abort();
    await new Promise<void>((resolve) => (answerAtLast = resolve));
    return answerNow(...given);
  };
  const digest = await digestOf(folder);
  const environment = { env: { HOME: folder, ...TRACED, ...PAID }, fetch, traceExporter, signal: controller.signal };
  const result = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'paid', digest }, environment);
  // Otherwise the request's own time limit would keep this test file running.
  answerAtLast();
  assert.equal(result.status === 'refused' ? result.code : '', 'stopped');
  assert.doesNotMatch(messageOf(result), /trace/);
  const spans = traceExporter.getFinishedSpans();
  const root = rootOf(spans);
  assert.deepEqual(statusOf(root), ['ERROR', 'stopped']);
  assert.deepEqual(spans.filter((span) => span !== root).map((span) => [span.name, span.attributes['briefrender.outcome']]), [['briefrender.story.propose', 'unfinished']]);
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

// Records a paid voice run with one request, as an editor of the web app does.
async function recordVoiceRun(exporter: MemoryTraceExporter): Promise<string> {
  let printed = '';
  const stream = { write: (text: string) => (printed += text) };
  const now = new Date();
  const request = { outcome: 'saved' as const, characters: 10, reportedCharacterCost: null, sentAt: now, endedAt: now };
  const voiceRun = { outcome: 'ok' as const, model: 'eleven_v3', usdPer1000Characters: 0.08, approvedRequests: 1, startedAt: now, endedAt: now, requests: [request] };
  await recordInTurn({ stdout: stream, stderr: stream }, async () => {
    const tracing = await startTracing(readTracingSettings(TRACED, { kind: 'on' }), exporter);
    tracing?.recordVoice(null, voiceRun);
  });
  return printed;
}

test('two paid stories at once and a voice run recorded meanwhile each have their whole trace', async (t) => {
  const folders = [await sourceFolder(t, REAL), await sourceFolder(t)];
  const voiceExporter = new MemoryTraceExporter();
  let voicePrinted: string | null = null;
  let waiting = 0;
  let letGo = () => {};
  const bothAreAsked = new Promise<void>((resolve) => (letGo = resolve));
  // Neither gets its first answer before both have asked and the voice run was recorded and sent.
  async function waitForTheOthers(): Promise<void> {
    waiting += 1;
    if (waiting === 2) {
      voicePrinted = await recordVoiceRun(voiceExporter);
      letGo();
    }
    await bothAreAsked;
  }
  const runs = await Promise.all(
    folders.map((folder) => {
      const fake = createFakeAnthropicFetch(goodAnswer);
      const heldFetch: typeof fetch = async (...given) => {
        await waitForTheOthers();
        return fake.fetch(...given);
      };
      return paid(folder, { fetch: heldFetch });
    }),
  );

  const traceIds = runs.map(({ result, spans }) => {
    assert.ok(result.status !== 'refused', JSON.stringify(result));
    assert.doesNotMatch(result.notes.join(), /another story|could not be|incomplete/);
    const root = rootOf(spans);
    assert.deepEqual(statusOf(root), [undefined, undefined]);
    assert.deepEqual(spans.map((span) => span.name).sort(), ['briefrender.story', 'briefrender.story.check', 'briefrender.story.propose']);
    return root.spanContext().traceId;
  });
  assert.notEqual(traceIds[0], traceIds[1]);
  assert.deepEqual(await readJson(folders[0]!, TRACE_WRITTEN_FILE), { trace_id: traceIds[0] });
  assert.equal(voicePrinted, '');
  assert.deepEqual(voiceExporter.getFinishedSpans().map((span) => span.name).sort(), ['briefrender.voice', 'briefrender.voice_request']);
  // A story leaves nothing for the flush of the other commands.
  assert.equal(await flushTracing(), null);
});

class RefusingExporter extends MemoryTraceExporter {
  override export(...[, done]: Parameters<MemoryTraceExporter['export']>): void {
    done({ code: 1, error: Object.assign(new Error('Secretzorb'), { code: 401 }) });
  }
}

test('a trace that does not arrive is said with the result, which stays what it was', async (t) => {
  const sentence = 'The trace of this run could not be sent to http://localhost:3000 (HTTP 401). The run itself is not affected.';
  const good = await sourceFolder(t);
  const { result } = await paid(good, { fetch: createFakeAnthropicFetch(goodAnswer).fetch, traceExporter: new RefusingExporter() });
  assert.ok(result.status !== 'refused', JSON.stringify(result));
  assert.equal(result.notes.at(-1), sentence);
  assert.match(await readFile(join(good, 'story-cost.json'), 'utf8'), /"requests_sent": 2,/);

  const failed = (await paid(await sourceFolder(t), { fetch: createFakeAnthropicFetch(() => ({ status: 400 })).fetch, traceExporter: new RefusingExporter() })).result;
  assert.equal(failed.status === 'refused' ? failed.code : '', 'model_failed');
  assert.ok(messageOf(failed).endsWith(` ${sentence}`), messageOf(failed));
  assert.ok(failed.cost !== null);
});

test('the story and its cost are on disk, and the folder is free, before the trace is waited for', async (t) => {
  const folder = await sourceFolder(t);
  let filesWhileSending: string[] = [];
  const waitForTrace = async (sending: Promise<string | null>) => {
    filesWhileSending = await readdir(folder);
    await sending;
    return 'Nobody waited.';
  };
  const { result } = await paid(folder, { fetch: createFakeAnthropicFetch(goodAnswer).fetch, waitForTrace });
  assert.ok(result.status !== 'refused' && result.notes.at(-1) === 'Nobody waited.', JSON.stringify(result));
  for (const name of ['story.json', 'story-cost.json']) {
    assert.ok(filesWhileSending.includes(name), name);
  }
  assert.ok(!filesWhileSending.some((name) => name.endsWith('.lock')), filesWhileSending.join());
});

test('a trace that cannot be started leaves the run unrecorded, says so, and stops nothing', async (t) => {
  const store = {
    get address(): string {
      throw new Error('Secretzorb');
    },
  } as unknown as TraceStore;
  const plan = { decision: { kind: 'save' as const, store, includeContent: false }, experimentAttempt: null };
  const recording = await startStoryRecording(await sourceFolder(t), { kind: 'stand_in' }, plan);
  assert.ok(!('status' in recording));
  assert.equal(recording.tracing, null);
  assert.deepEqual(recording.notes, ['The trace of this run is not recorded, because of an error in this program. The run itself is not affected.']);
  assert.equal(await recording.send(), null);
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

test('when the story cannot be written either, the refusal still says what became of the cost and the trace', async (t) => {
  for (const isAnswerGood of [true, false]) {
    const folder = await sourceFolder(t, REAL);
    const { fetch } = createFakeAnthropicFetch((body) => {
      // Folders that appear in the place of the files during the run make each write fail.
      for (const name of ['story.json', 'story-cost.json', TRACE_WRITTEN_FILE]) {
        mkdirSync(join(folder, name), { recursive: true });
      }
      return isAnswerGood ? goodAnswer(body) : { status: 400 };
    });
    const { result } = await paid(folder, { fetch });
    assert.ok(result.status === 'refused' && result.cost !== null, JSON.stringify(result));
    assert.equal(result.code, isAnswerGood ? 'cannot_write' : 'model_failed');
    assert.match(result.message, isAnswerGood ? /^Cannot write story\.json \(E[A-Z]+\)\. / : /^No story was made\. /);
    assert.match(result.message, / What this run cost could not be written down: Cannot write story-cost\.json \(E[A-Z]+\)\. Cannot write [^\n]+trace-written\.json \(E[A-Z]+\)\. /);
  }
});
