// The privacy promise of docs/tracing-with-langfuse.md: with content capture off, no text
// of the deck, a prompt or a reply leaves with a trace. The deck here holds a made-up word
// in every place where a person can write one, and the test looks for those words in the
// very JSON that would be sent to the server.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { JsonTraceSerializer } from '@opentelemetry/otlp-transformer';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { runCli } from '../../cli/src/cli.ts';
import { fakeElevenLabs, speechReply, toneMp3 } from '../../media-executor/src/testing/fake-elevenlabs.ts';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { runDirector } from '../director/director-graph.ts';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import { defaultPlanSettings } from '../director/plan-settings.ts';
import { readInputDeck } from '../director/testing/reference-runs.ts';
import type { RunFacts } from './langfuse-run.ts';
import { flushTracing, startTracing, readTracingSettings } from './langfuse-setup.ts';
import { GatewayError } from './model-gateway.ts';
import type { ModelGateway, TextRequest } from './model-gateway.ts';
import { MemoryTraceExporter } from './testing/memory-trace-exporter.ts';

const TRACED_ENV = { LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' };
const RUN_FACTS = { environment: 'stand-in', sessionId: '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11' } as const;

// Words that reach a prompt.
const PROMPT_WORDS = {
  title: 'Titlezorb',
  notes: 'Noteszorb',
  chartTitle: 'Charttitlezorb',
  category: 'Categoryzorb',
  series: 'Serieszorb',
  unit: 'Unitzorb',
  cell: 'Cellzorb',
  point: 'Pointzorb',
};
// Words that only the deck holds, or only a model's reply or an error.
const OTHER_WORDS = {
  fact: 'Factzorb',
  factFile: 'Factfilezorb',
  fileName: 'Filenamezorb',
  deckId: 'Deckidzorb',
  reply: 'Replyzorb',
  evidenceId: 'Evidencezorb',
  error: 'Errorzorb',
};
// A word that only the environment holds.
const ENVIRONMENT_WORD = 'Environmentzorb';
const ALL_WORDS = [...Object.values(PROMPT_WORDS), ...Object.values(OTHER_WORDS), ENVIRONMENT_WORD];

// Every variable the installed @langfuse (6.2.0) and @opentelemetry (2.12.2, 0.223.3) packages
// read, except the keys and the address. Search the packages again when they are updated.
const LIBRARY_VARIABLES = [
  // Text that the libraries can write on a span or on the resource sent with it.
  'LANGFUSE_RELEASE',
  'LANGFUSE_TRACING_ENVIRONMENT',
  'OTEL_RESOURCE_ATTRIBUTES',
  'OTEL_SERVICE_NAME',
  // Numbers and switches, which should never be sent.
  'LANGFUSE_DEBUG',
  'LANGFUSE_FLUSH_AT',
  'LANGFUSE_FLUSH_INTERVAL',
  'LANGFUSE_LOG_LEVEL',
  'LANGFUSE_MEDIA_UPLOAD_ENABLED',
  'LANGFUSE_OTEL_COMPRESSION',
  'LANGFUSE_OTEL_MAX_BATCH_SIZE_BYTES',
  'LANGFUSE_TIMEOUT',
  'OTEL_ATTRIBUTE_COUNT_LIMIT',
  'OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT',
  'OTEL_BSP_EXPORT_TIMEOUT',
  'OTEL_BSP_MAX_EXPORT_BATCH_SIZE',
  'OTEL_BSP_MAX_QUEUE_SIZE',
  'OTEL_BSP_SCHEDULE_DELAY',
  'OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT',
  'OTEL_SPAN_ATTRIBUTE_PER_EVENT_COUNT_LIMIT',
  'OTEL_SPAN_ATTRIBUTE_PER_LINK_COUNT_LIMIT',
  'OTEL_SPAN_ATTRIBUTE_VALUE_LENGTH_LIMIT',
  'OTEL_SPAN_EVENT_COUNT_LIMIT',
  'OTEL_SPAN_LINK_COUNT_LIMIT',
  'OTEL_TRACES_SAMPLER',
  'OTEL_TRACES_SAMPLER_ARG',
  // Where to send and how. The spans here stay in memory, so these are not used at all.
  ...['', 'TRACES_'].flatMap((signal) =>
    ['CERTIFICATE', 'CLIENT_CERTIFICATE', 'CLIENT_KEY', 'COMPRESSION', 'ENDPOINT', 'HEADERS', 'TIMEOUT'].map(
      (setting) => `OTEL_EXPORTER_OTLP_${signal}${setting}`,
    ),
  ),
];

async function deckWithSecretWords(): Promise<Deck> {
  const deck = await readInputDeck('charts');
  deck.id = OTHER_WORDS.deckId;
  deck.source = {
    filename: `${OTHER_WORDS.fileName}.pptx`,
    facts: [{ id: 'f1', statement: OTHER_WORDS.fact, source: { kind: 'file', path: OTHER_WORDS.factFile } }],
  };
  const [firstUnit] = deck.units;
  const heading = deck.elements.el_1_1;
  const pointElement = deck.elements.el_3_4;
  const tableElement = deck.elements.el_3_3;
  const chart = deck.elements.el_1_2;
  assert.ok(firstUnit && heading && pointElement && tableElement && chart);

  firstUnit.text_context = PROMPT_WORDS.title;
  firstUnit.speaker_notes = PROMPT_WORDS.notes;
  heading.text = PROMPT_WORDS.title;
  Object.assign(pointElement, { kind: 'text', role: 'point', native_chart: null, text: PROMPT_WORDS.point, fact_ids: ['f1'] });
  Object.assign(tableElement, { kind: 'table', native_chart: null, table: [[PROMPT_WORDS.cell, '1']] });
  chart.native_chart = {
    chart_type: 'BAR',
    title: PROMPT_WORDS.chartTitle,
    categories: [PROMPT_WORDS.category, 'B'],
    series: [{ name: PROMPT_WORDS.series, values: [1, 2] }],
    y_axis: { label: PROMPT_WORDS.unit },
  };
  return deck;
}

// The stand-in, with every request's prompt remembered. `misbehave` may throw instead of an
// answer, or give the reply to use in place of the stand-in's.
function watchedStandIn(misbehave: (request: TextRequest) => unknown = () => undefined) {
  const prompts: string[] = [];
  const inner = createFreeStandInGateway();
  const gateway: ModelGateway = {
    name: inner.name,
    async sendText(request) {
      prompts.push(request.prompt);
      misbehave(request);
      const reply = await inner.sendText(request);
      return { ...reply, value: `${reply.value} ${OTHER_WORDS.reply}` };
    },
    async sendJson(request) {
      prompts.push(request.prompt);
      const otherReply = misbehave(request);
      const reply = await inner.sendJson(request);
      return otherReply === undefined ? reply : { ...reply, value: request.schema.parse(otherReply) };
    },
  };
  return { gateway, prompts };
}

// Runs the director, traced, and returns the JSON of every span as it would be sent.
async function sentJson(gateway: ModelGateway, contentSetting: Record<string, string> = {}, runFacts: RunFacts | null = RUN_FACTS) {
  const deck = await deckWithSecretWords();
  const exporter = new MemoryTraceExporter();
  const decision = readTracingSettings({ ...TRACED_ENV, ...contentSetting }, { kind: 'on' });
  const tracing = await startTracing(decision, exporter, runFacts === null ? undefined : async () => runFacts);
  assert.ok(tracing !== null);
  let failure: unknown = null;
  try {
    await runDirector(deck, tracing.traceGateway(gateway), defaultPlanSettings(deck), undefined, tracing);
  } catch (error) {
    failure = error;
  }
  assert.equal(await flushTracing(), null);
  const spans = exporter.getFinishedSpans();
  const json = new TextDecoder().decode(JsonTraceSerializer.serializeRequest(spans));
  assert.ok(json.includes('"briefrender.plan"'));
  assert.equal(json.includes(RUN_FACTS.sessionId), runFacts !== null);
  return { json, failure };
}

function wordsIn(text: string): string[] {
  const lowerCaseText = text.toLowerCase();
  return ALL_WORDS.filter((word) => lowerCaseText.includes(word.toLowerCase()));
}

test('with content capture on, the words are found, so the tests below can see a leak', async () => {
  const { gateway, prompts } = watchedStandIn();
  const { json, failure } = await sentJson(gateway, { BRIEFRENDER_TRACE_CONTENT: '1' });
  assert.equal(failure, null);
  assert.deepEqual(wordsIn(prompts.join('\n')), [...Object.values(PROMPT_WORDS), OTHER_WORDS.reply]);
  assert.deepEqual(wordsIn(json), [...Object.values(PROMPT_WORDS), OTHER_WORDS.reply]);
});

test('a run that works sends none of the words', async () => {
  const { gateway } = watchedStandIn();
  const { json, failure } = await sentJson(gateway);
  assert.equal(failure, null);
  assert.deepEqual(wordsIn(json), []);
});

for (const [name, stage, error] of [
  ['a table or chart request that fails', 'annotate', new Error(OTHER_WORDS.error)],
  ['an outline request that fails', 'outline', new GatewayError('invalid_reply', OTHER_WORDS.error, { cause: new Error(OTHER_WORDS.reply) })],
  ['a narration request that fails', 'narration', new GatewayError('provider_error', OTHER_WORDS.error)],
] as const) {
  test(`${name} sends none of the words`, async () => {
    const { gateway } = watchedStandIn((request) => {
      if (request.stage === stage) throw error;
    });
    const { json, failure } = await sentJson(gateway);
    // The error itself does carry the word.
    assert.ok(failure instanceof Error && failure.message.includes(OTHER_WORDS.error));
    assert.deepEqual(wordsIn(json), []);
  });
}

test('a retry after an unknown evidence id sends none of the words', async () => {
  const wrongReply = { sentences: [{ text: OTHER_WORDS.reply, evidence_refs: [OTHER_WORDS.evidenceId] }] };
  const { gateway, prompts } = watchedStandIn((request) => (request.stage === 'narration' ? wrongReply : undefined));
  const { json, failure } = await sentJson(gateway);

  assert.equal(failure, null);
  // The retry's prompt repeats the unknown id, and the plan's note does too.
  assert.ok(prompts.some((prompt) => prompt.includes(OTHER_WORDS.evidenceId)));
  assert.ok(json.includes('scn_01 retry') && json.includes('scenes_with_dropped_citations'));
  assert.deepEqual(wordsIn(json), []);
});

for (const variable of LIBRARY_VARIABLES) {
  test(`text in ${variable} is not sent`, async (t) => {
    const valueBefore = process.env[variable];
    t.after(() => {
      if (valueBefore === undefined) delete process.env[variable];
      else process.env[variable] = valueBefore;
    });
    // OTEL_RESOURCE_ATTRIBUTES is read as a list of names and values.
    const value = variable === 'OTEL_RESOURCE_ATTRIBUTES' ? `owner=${ENVIRONMENT_WORD}` : ENVIRONMENT_WORD;
    process.env[variable] = value;

    // Also without run facts, where the library looks for an environment by itself.
    for (const runFacts of [RUN_FACTS, null]) {
      const { json, failure } = await sentJson(watchedStandIn().gateway, {}, runFacts);
      assert.equal(failure, null);
      assert.deepEqual(wordsIn(json), []);
    }
    assert.equal(process.env[variable], value);
  });
}

// Words of a paid voice run, each in a place where a person or the service can write one.
const VOICE_WORDS = {
  spoken: 'Spokenzorb',
  sceneId: 'Scenezorb',
  folder: 'Folderzorb',
  // The id of a cloned voice can point to a person.
  voiceId: 'Voiceidzorb',
  key: 'Keyzorb',
  answer: 'Answerzorb',
};

test('a paid voice run sends no spoken text, hash, scene, file, folder, voice, key or reason, also with content capture on', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'briefrender-voice-privacy-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const folder = join(scratch, VOICE_WORDS.folder);
  await writeMarkerJob(folder);
  const planPath = join(folder, 'plan.json');
  const plan = JSON.parse(await readFile(planPath, 'utf8'));
  for (const [index, scene] of plan.scenes.entries()) {
    scene.id = `${VOICE_WORDS.sceneId}_${index}`;
    scene.narration.text = `${VOICE_WORDS.spoken} number ${index}.`;
  }
  await writeFile(planPath, JSON.stringify(plan));

  const mp3 = await toneMp3(1);
  const service = fakeElevenLabs((request, index) => {
    const headers = { 'character-cost': index === 0 ? '7' : VOICE_WORDS.answer, 'request-id': VOICE_WORDS.answer };
    return index === 0 ? new Response(JSON.stringify(speechReply(request.text, mp3, 1)), { headers }) : new Response(VOICE_WORDS.answer, { headers });
  });
  const exporter = new MemoryTraceExporter();
  const env = { ...TRACED_ENV, HOME: scratch, BRIEFRENDER_TRACE_CONTENT: '1', ELEVENLABS_API_KEY: VOICE_WORDS.key };
  let printed = '';
  const io = { stdout: { write: (text: string) => (printed += text) }, stderr: { write: (text: string) => (printed += text) } };
  const argv = ['voice', folder, '--driver', 'elevenlabs', '--voice', VOICE_WORDS.voiceId];
  const environment = { env, fetch: service.fetch, traceExporter: exporter };
  assert.equal(await runCli(argv, io, environment), 0, printed);
  const digest = /--confirm-cost ([0-9a-f]{64})/.exec(printed)?.[1] ?? assert.fail(printed);
  assert.equal(await runCli([...argv, '--confirm-cost', digest], io, environment), 1);
  assert.equal(await flushTracing(), null);

  const spans = exporter.getFinishedSpans();
  // One clip was saved, and the second answer could not be used.
  assert.deepEqual(spans.map((span) => span.name), ['briefrender.voice_request', 'briefrender.voice_request', 'briefrender.voice']);
  const json = new TextDecoder().decode(JsonTraceSerializer.serializeRequest(spans)).toLowerCase();
  const costRecord = await readFile(join(folder, 'voice-cost.json'), 'utf8');
  const { reason } = JSON.parse(costRecord).requests[1];
  const clipNames = await readdir(join(folder, 'voice', 'elevenlabs'));
  const clipHashes = clipNames.flatMap((name) => name.match(/[0-9a-f]{12}/g) ?? []);
  const textHashes = service.requests.map((request) => createHash('sha256').update(request.text).digest('hex').slice(0, 12));
  assert.ok(typeof reason === 'string' && clipHashes.length > 0 && textHashes.length === 2);
  for (const secret of [...Object.values(VOICE_WORDS), reason, digest, ...clipNames, ...clipHashes, ...textHashes, plan.id]) {
    assert.ok(!json.includes(secret.toLowerCase()), secret);
  }
  assert.ok(json.includes('eleven_multilingual_v2') && json.includes('reported_character_cost'));
});
