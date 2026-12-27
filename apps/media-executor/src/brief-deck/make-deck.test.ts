import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parseBrief, readBrief } from '../../../../packages/contracts/src/brief.ts';
import { parseDeck } from '../../../../packages/contracts/src/deck.ts';
import type { Deck, VisualElement } from '../../../../packages/contracts/src/deck.ts';
import { pngOf } from '../testing/png.ts';
import { DEFAULT_BRAND } from './brand.ts';
import type { Brand } from './brand.ts';
import { deckJsonText, makeDeck } from './make-deck.ts';

const LOGO_BRAND: Brand = { ...DEFAULT_BRAND, logo: { png: pngOf(300, 90), widthPx: 300, heightPx: 90 } };

async function makeSample(brand = DEFAULT_BRAND) {
  const briefBytes = new Uint8Array(await readFile(new URL('./samples/week-of-pull-requests.brief.json', import.meta.url)));
  const reading = readBrief(briefBytes);
  assert.ok(reading.status === 'valid');
  const made = makeDeck({ brief: reading.brief, briefBytes, briefFileName: 'week.brief.json', brand });
  assert.ok(made.status === 'made', JSON.stringify(made));
  return { brief: reading.brief, ...made };
}

function elementsOf(deck: Deck, unitIndex: number): VisualElement[] {
  return (deck.units[unitIndex]?.element_ids ?? []).map((id) => deck.elements[id] as VisualElement);
}

test('one unit per slide; each thing on it is one element with a role and its facts', async () => {
  const { deck, brief } = await makeSample();
  assert.equal(deck.units.length, brief.slides.length);
  assert.ok(deck.units.every((unit) => unit.background === null));
  const summary = [0, 1, 2, 3].map((index) => elementsOf(deck, index).map(({ role, kind, fact_ids }) => [role, kind, fact_ids]));
  assert.deepEqual(summary, [
    [['kicker', 'text', undefined], ['title', 'text', undefined], ['subtitle', 'text', undefined]],
    [
      ['kicker', 'text', undefined],
      ['heading', 'text', undefined],
      ['point', 'text', ['f_merged_count', 'f_refunds']],
      ['point', 'text', ['f_retry']],
      ['point', 'text', ['f_index']],
    ],
    [['kicker', 'text', undefined], ['heading', 'text', undefined], ['chart', 'chart', ['f_latency']]],
    [['kicker', 'text', undefined], ['heading', 'text', undefined], ['code', 'code_output', ['f_retry_code']]],
  ]);
  assert.deepEqual(elementsOf(deck, 2)[2]?.native_chart, {
    chart_type: 'bar',
    categories: ['Before the index', 'After the index'],
    series: [{ values: [480, 95] }],
    y_axis: { label: 'Median time in ms' },
  });
  assert.deepEqual(deck.source.facts, brief.facts);
  assert.ok(Object.values(deck.elements).every(({ bbox }) => bbox.w > 0 && bbox.h > 0 && bbox.x + bbox.w <= 1 && bbox.y + bbox.h <= 0.800001));
});

test('deck.json reads back as the same deck, and holds each text once', async () => {
  const { deck } = await makeSample(LOGO_BRAND);
  const text = deckJsonText(deck);
  assert.deepEqual(parseDeck(JSON.parse(text)), deck);
  assert.equal(text.split('A failed payment call is now retried at most twice (#412)').length, 2);
  assert.doesNotMatch(text, /text_context/);
});

test('the same input gives the same deck; the brand changes the look, not the id', async () => {
  const first = await makeSample();
  assert.equal(deckJsonText(first.deck), deckJsonText((await makeSample()).deck));
  const branded = await makeSample(LOGO_BRAND);
  assert.equal(branded.deck.id, first.deck.id);
  assert.equal(branded.deck.brand?.logo?.path, branded.logoFile?.path);
  assert.match(branded.logoFile?.path ?? '', /^assets\/[0-9a-f]{64}\.png$/);
  assert.equal(first.logoFile, null);
});

test('text that cannot be drawn is refused with its slide', () => {
  const fact = { id: 'f1', statement: 's', source: { kind: 'statement', by: 'x' } };
  const chart = { categories: ['a', 'b', 'c', 'd', 'e', 'f'], values: [1e15, 1, 2, 3, 4, 0.1 + 0.2], fact_ids: ['f1'] };
  const slides = [
    { kind: 'title', heading: 'Ship it 🚀' },
    { kind: 'points', heading: 'x', points: [{ text: 'WWWWW WWW '.repeat(9).trim(), fact_ids: ['f1'] }] },
    { kind: 'chart', heading: 'x', chart },
  ];
  const parsed = parseBrief({ schema_version: 1, title: 'T', facts: [fact], slides });
  assert.ok(parsed.status === 'valid');
  const made = makeDeck({ brief: parsed.brief, briefBytes: new Uint8Array(), briefFileName: 'x', brand: DEFAULT_BRAND });
  assert.ok(made.status === 'refused');
  assert.deepEqual(made.issues.map((issue) => `${issue.code}: ${issue.message}`), [
    'characters_not_drawable: Slide 1, heading uses characters that Liberation Sans cannot draw: U+1F680 🚀; remove or replace them.',
    'text_does_not_fit: Slide 2, point 1 needs 3 lines but only 2 fit; shorten it.',
    'text_does_not_fit: Slide 3, value 1 holds a word that is wider than its box; shorten or split it.',
    'text_does_not_fit: Slide 3, value 6 holds a word that is wider than its box; shorten or split it.',
  ]);
});
