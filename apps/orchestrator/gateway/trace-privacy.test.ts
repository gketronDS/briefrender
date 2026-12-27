// The privacy promise of docs/tracing-with-langfuse.md: with content capture off, no text
// of the deck, a prompt or a reply leaves with a trace. The deck here holds a made-up word
// in every place where a person can write one, and the test looks for those words in the
// very JSON that would be sent to the server.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JsonTraceSerializer } from '@opentelemetry/otlp-transformer';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { runDirector } from '../director/director-graph.ts';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import { defaultPlanSettings } from '../director/plan-settings.ts';
import { readInputDeck } from '../director/testing/reference-runs.ts';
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
const ALL_WORDS = [...Object.values(PROMPT_WORDS), ...Object.values(OTHER_WORDS)];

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
async function sentJson(gateway: ModelGateway, contentSetting: Record<string, string> = {}) {
  const deck = await deckWithSecretWords();
  const exporter = new MemoryTraceExporter();
  const tracing = await startTracing(readTracingSettings({ ...TRACED_ENV, ...contentSetting }, { kind: 'on' }), exporter, async () => RUN_FACTS);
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
  assert.ok(json.includes('"briefrender.plan"') && json.includes(RUN_FACTS.sessionId));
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
