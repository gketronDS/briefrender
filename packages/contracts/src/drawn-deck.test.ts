import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDeck } from './deck.ts';
import { chartValueText, readDeckFacts, shownTexts } from './drawn-deck.ts';

const box = { x: 0, y: 0, w: 1, h: 1 };
const fact = { id: 'f1', statement: 'Four were merged.', source: { kind: 'statement', by: 'x' } };
const brand = { name: 'b', colors: { background: '#ffffff', text: '#000000', accent: '#0000ff', muted: '#555555' }, font_family: 'Inter' };

function rawDeck() {
  return {
    id: 'd',
    source: { format: 'brief', facts: [fact] },
    brand,
    units: [{ id: 'unit_1', index: 1, kind: 'slide', element_ids: ['a', 'b', 'c'] }],
    elements: {
      a: { id: 'a', kind: 'text', role: 'point', bbox: box, content_hash: '', text: 'Four merged', fact_ids: ['f1'] },
      b: { id: 'b', kind: 'chart', role: 'chart', bbox: box, content_hash: '', native_chart: { chart_type: 'bar', categories: ['May', 'June'], series: [{ values: [3, 0.0000001] }], y_axis: { label: 'days' } } },
      c: { id: 'c', kind: 'code_output', role: 'code', bbox: box, content_hash: '', text: 'x = 1', code_language: 'Python' },
    } as Record<string, Record<string, unknown>>,
  };
}

test('the new fields are read and written back', () => {
  const deck = parseDeck(rawDeck());
  assert.equal(deck.brand?.font_family, 'Inter');
  assert.equal(deck.elements.a?.role, 'point');
  assert.deepEqual(deck.elements.a?.fact_ids, ['f1']);
  assert.equal(deck.elements.c?.code_language, 'Python');
});

test('the new fields have limits', () => {
  const changes: ((raw: ReturnType<typeof rawDeck>) => void)[] = [
    (raw) => (raw.elements.a!.role = 'x'.repeat(41)),
    (raw) => (raw.elements.a!.fact_ids = Array(21).fill('f1')),
    (raw) => (raw.elements.a!.fact_ids = 'f1'),
    (raw) => (raw.elements.c!.code_language = 7),
    (raw) => (raw.brand = { ...brand, colors: { ...brand.colors, text: 'red:x=1' } }),
    (raw) => (raw.brand = { ...brand, font_family: 'x'.repeat(81) }),
  ];
  for (const change of changes) {
    const raw = rawDeck();
    change(raw);
    assert.throws(() => parseDeck(raw), String(change));
  }
});

test('a drawn unit takes its text context from its elements, so the two cannot disagree', () => {
  const raw = rawDeck();
  Object.assign(raw.units[0]!, { text_context: 'an old text' });
  raw.elements.a!.text = 'Five merged';
  const [unit] = parseDeck(raw).units;
  assert.equal(unit?.text_context, 'Five merged\ndays\n3\nMay\n1e-7\nJune\nPython\nx = 1');
});

test('a deck with no brand, or a unit with a picture, keeps its own text context', () => {
  const { brand: _brand, ...unbranded } = rawDeck();
  Object.assign(unbranded.units[0]!, { text_context: 'as written' });
  assert.equal(parseDeck(unbranded).units[0]?.text_context, 'as written');
  const pictured = rawDeck();
  Object.assign(pictured.units[0]!, { text_context: 'as written', background: { sha256: 'a', media_type: 'image/png', path: 'p' } });
  assert.equal(parseDeck(pictured).units[0]?.text_context, 'as written');
});

test('chart data of the wrong shape shows no texts instead of failing', () => {
  const raw = rawDeck();
  raw.elements.b!.native_chart = { categories: 'x', series: [{ values: ['1'] }] };
  assert.deepEqual(shownTexts(parseDeck(raw).elements.b!), []);
});

test('a value is written as JavaScript writes the number', () => {
  assert.deepEqual([1250000, 0.5, 1e-7].map(chartValueText), ['1250000', '0.5', '1e-7']);
});

test('facts: an element cites the facts that the deck defines; other ids are reported', () => {
  const raw = rawDeck();
  raw.elements.b!.fact_ids = ['f1', 'f_none\u001b'];
  raw.elements.c!.fact_ids = ['f_none'];
  const facts = readDeckFacts(parseDeck(raw));
  assert.deepEqual([...facts.factIdsByElementId], [['a', ['f1']], ['b', ['f1']]]);
  assert.deepEqual(facts.problems, [
    'Element "b" cites the fact "f_none\\u001b", which deck.json does not define.',
    'Element "c" cites the fact "f_none", which deck.json does not define.',
  ]);
});

test('a fact defined twice backs nothing, because a citation of it would lead to two statements', () => {
  const raw = rawDeck();
  const other = { ...fact, id: 'f2' };
  raw.source.facts = [fact, other, { ...fact, statement: 'Nine were merged.' }];
  raw.elements.a!.fact_ids = ['f1', 'f2'];
  const facts = readDeckFacts(parseDeck(raw));
  assert.deepEqual([...facts.factIdsByElementId], [['a', ['f2']]]);
  assert.deepEqual(facts.problems, ['Element "a" cites the fact "f1", which deck.json defines more than once.']);
});

test('facts that cannot be read back no citation; a deck without citations has no problem', () => {
  const raw = rawDeck();
  raw.source.facts = [{ id: 'f1' }] as never;
  const broken = readDeckFacts(parseDeck(raw));
  assert.equal(broken.factIdsByElementId.size, 0);
  assert.deepEqual(broken.problems, ['The facts in deck.json cannot be read, so no citation counts.']);

  delete raw.elements.a!.fact_ids;
  assert.deepEqual(readDeckFacts(parseDeck(raw)).problems, []);
});
