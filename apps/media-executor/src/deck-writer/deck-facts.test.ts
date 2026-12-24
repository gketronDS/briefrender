import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { parseBrief } from '../../../../packages/contracts/src/brief.ts';
import type { Deck, VisualElement } from '../../../../packages/contracts/src/deck.ts';
import { decomposePptx } from '../decompose-pptx.ts';
import { DEFAULT_BRAND } from './brand.ts';
import { linkFactsToDeck, parseDeckFacts } from './deck-facts.ts';
import type { DeckFacts } from './deck-facts.ts';
import { writeDeck } from './write-deck.ts';

const BRIEF_BYTES = Buffer.from('the brief file, byte for byte');
const statement = { kind: 'statement', by: 'x' };
const parsed = parseBrief({
  schema_version: 1,
  title: 'T',
  facts: [{ id: 'f1', statement: 'one', source: statement }, { id: 'f2', statement: 'two', source: statement }],
  slides: [
    { kind: 'points', heading: 'Same', points: [{ text: 'Same', fact_ids: ['f1'] }, { text: 'Same', fact_ids: ['f2', 'f1', 'f2'] }] },
    { kind: 'closing', heading: 'End' },
  ],
});
assert.ok(parsed.status === 'valid');
const written = writeDeck({ brief: parsed.brief, briefBytes: BRIEF_BYTES, brand: DEFAULT_BRAND });
assert.ok(written.status === 'written');
const facts: DeckFacts = written.facts;
const { deck: originalDeck } = await decomposePptx(written.pptx, 'deck.pptx', { outputDir: tmpdir(), renderSlideImages: false });

function editedDeck(edit: (deck: Deck) => void): Deck {
  const deck = structuredClone(originalDeck);
  edit(deck);
  return deck;
}

function elementWithText(deck: Deck, slide: number, position: number): VisualElement {
  const id = deck.units[slide - 1]?.element_ids[position] as string;
  return deck.elements[id] as VisualElement;
}

test('the sidecar records both hashes, the facts and each shape', () => {
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  assert.equal(facts.brief_sha256, sha256(BRIEF_BYTES));
  assert.equal(facts.deck_sha256, sha256(written.status === 'written' ? written.pptx : BRIEF_BYTES));
  assert.deepEqual(facts.facts, parsed.status === 'valid' && parsed.brief.facts);
  assert.deepEqual(facts.shapes.map((shape) => [shape.slide_index, shape.role, shape.text, shape.fact_ids]), [
    [1, 'heading', 'Same', []],
    [1, 'point', 'Same', ['f1']],
    [1, 'point', 'Same', ['f2', 'f1']],
    [2, 'heading', 'End', []],
  ]);
  assert.equal(new Set(facts.shapes.map((shape) => shape.shape_id)).size, 4);
  assert.deepEqual(parseDeckFacts(JSON.parse(JSON.stringify(facts))), facts);
});

test('three shapes with the same text are told apart, without looking at the text', () => {
  const linked = linkFactsToDeck(originalDeck, facts);
  assert.ok(linked.status === 'linked');
  const factIds = originalDeck.units[0]?.element_ids.map((id) => linked.factIdsByElementId.get(id));
  assert.deepEqual(factIds, [[], ['f1'], ['f2', 'f1']]);
  const roles = originalDeck.units[0]?.element_ids.map((id) => linked.roleByElementId.get(id));
  assert.deepEqual(roles, ['heading', 'point', 'point']);
});

test('a deck with another hash is refused, even when every text is the same', () => {
  const linked = linkFactsToDeck(editedDeck((deck) => (deck.source.sha256 = 'f'.repeat(64))), facts);
  assert.ok(linked.status === 'refused');
  assert.deepEqual(linked.issues.map((issue) => issue.code), ['deck_changed']);
});

test('a changed deck is reported before every detail', () => {
  const deck = editedDeck((edited) => {
    edited.source.sha256 = 'f'.repeat(64);
    elementWithText(edited, 1, 1).text = 'Changed';
  });
  const lacksCitedFact = { ...facts, facts: facts.facts.slice(0, 1) };
  const linked = linkFactsToDeck(deck, lacksCitedFact);
  assert.ok(linked.status === 'refused');
  assert.deepEqual(linked.issues.map((issue) => issue.code), ['deck_changed', 'undefined_fact', 'text_changed']);
});

test('an edited, a removed and an added shape are each named', () => {
  const deck = editedDeck((edited) => {
    elementWithText(edited, 1, 1).text = 'Changed\u001b';
    const removedId = edited.units[0]?.element_ids[2] as string;
    delete edited.elements[removedId];
    elementWithText(edited, 2, 0).source_ref = { slide: 2, shape_id: 9 };
  });
  const linked = linkFactsToDeck(deck, facts);
  assert.ok(linked.status === 'refused');
  assert.deepEqual(linked.issues.map((issue) => issue.code), ['text_changed', 'shape_missing', 'shape_missing', 'unknown_shape']);
  assert.match(linked.issues[0]?.message ?? '', /^Slide 1: the text "Same" now reads "Changed\\u001b"/);
});

test('two elements with one shape id are refused, not matched to the same facts twice', () => {
  const deck = editedDeck((edited) => {
    elementWithText(edited, 1, 2).source_ref = elementWithText(edited, 1, 1).source_ref;
  });
  const linked = linkFactsToDeck(deck, facts);
  assert.ok(linked.status === 'refused');
  assert.deepEqual(linked.issues.map((issue) => issue.code), ['shape_missing', 'unknown_shape']);
});

test('a record whose citations do not hold is not linked', () => {
  const [first, second] = facts.facts;
  assert.ok(first && second);
  const citesNobody = { ...facts, shapes: facts.shapes.map((shape) => ({ ...shape, fact_ids: shape.fact_ids.length > 0 ? ['f_nobody'] : [] })) };
  const lacksCitedFact = { ...facts, facts: [first] };
  const repeatsFact = { ...facts, facts: [first, second, { ...second, statement: 'another' }] };
  const cases: [DeckFacts, string[], RegExp][] = [
    [citesNobody, ['undefined_fact', 'undefined_fact'], /^Slide 1: the text "Same" cites the fact "f_nobody", which deck-facts\.json does not define\.$/],
    [lacksCitedFact, ['undefined_fact'], /cites the fact "f2"/],
    [repeatsFact, ['duplicate_fact'], /^deck-facts\.json defines the fact "f2" more than once\.$/],
  ];
  for (const [record, codes, message] of cases) {
    const linked = linkFactsToDeck(originalDeck, record);
    assert.ok(linked.status === 'refused', codes[0]);
    assert.deepEqual(linked.issues.map((issue) => issue.code), codes);
    assert.match(linked.issues[0]?.message ?? '', message);
  }
});

test('a damaged sidecar is refused when it is read', () => {
  assert.throws(() => parseDeckFacts({ ...facts, deck_sha256: 'x' }));
  assert.throws(() => parseDeckFacts({ ...facts, extra: true }));
});
