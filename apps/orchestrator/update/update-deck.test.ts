import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck, VisualElement } from '../../../packages/contracts/src/deck.ts';
import { changedBrief, deckOf, sampleBrief, setFirstPoint } from './testing/sample-job.ts';
import { shownText, updateDeck } from './update-deck.ts';

const POINT_1 = 'el_2_2';
const newTestCount = deckOf(changedBrief((brief) => setFirstPoint(brief, 'All 324 checkout tests pass')));

function updated(old: Deck, generated: Deck) {
  const result = updateDeck(old, generated);
  assert.ok(result.status === 'updated', JSON.stringify(result));
  return result;
}

function element(deck: Deck, id: string): VisualElement {
  const found = deck.elements[id];
  assert.ok(found !== undefined);
  return found;
}

test('only the changed element is replaced, and the deck takes the new id and facts', () => {
  const old = deckOf(sampleBrief());
  const { deck, changes } = updated(old, newTestCount);
  assert.deepEqual(changes.map(({ name, before, after }) => [name, before.text, after.text]), [
    ['Slide 2, point 1', 'All 318 checkout tests pass', 'All 324 checkout tests pass'],
  ]);
  assert.equal(deck.id, newTestCount.id);
  assert.deepEqual(deck.source, newTestCount.source);
  for (const id of Object.keys(old.elements).filter((candidate) => candidate !== POINT_1)) {
    assert.deepEqual(deck.elements[id], old.elements[id], id);
  }
  // Without changes by hand the result is the deck the new brief gives on its own.
  assert.deepEqual(deck.elements, newTestCount.elements);
});

test('texts, boxes and colours changed by hand stay when the brief does not change them', () => {
  const old = deckOf(sampleBrief());
  element(old, 'el_2_3').text = 'Refunds: Tuesday';
  const movedBox = { x: 0.2, y: 0.3, w: 0.5, h: 0.2 };
  element(old, POINT_1).bbox = movedBox;
  Object.assign(old.brand ?? {}, { name: 'By hand' });

  const { deck, changes } = updated(old, newTestCount);
  assert.equal(element(deck, 'el_2_3').text, 'Refunds: Tuesday');
  assert.deepEqual(element(deck, POINT_1).bbox, movedBox);
  assert.equal(element(deck, POINT_1).text, 'All 324 checkout tests pass');
  assert.equal(deck.brand?.name, 'By hand');
  assert.equal(changes.length, 1);
});

test('a text changed by hand and by the brief is refused, unless both say the same', () => {
  const old = deckOf(sampleBrief());
  element(old, POINT_1).text = 'Nearly all tests pass';
  const result = updateDeck(old, newTestCount);
  assert.ok(result.status === 'refused');
  assert.deepEqual(result.issues.map((issue) => issue.code), ['hand_edit_conflict']);
  assert.match(result.issues[0]?.message ?? '', /^Slide 2, point 1 was changed by hand/);

  element(old, POINT_1).text = 'All 324 checkout tests pass';
  assert.equal(element(updated(old, newTestCount).deck, POINT_1).content_hash, element(newTestCount, POINT_1).content_hash);
});

test('a longer title takes its new box and moves the subtitle, unless it was moved by hand', () => {
  const longTitle = deckOf(changedBrief((brief) => (brief.slides[0] = { kind: 'title', heading: 'The checkout team and its whole long week in review' })));
  const { deck, changes } = updated(deckOf(sampleBrief()), longTitle);
  assert.deepEqual(deck.elements, longTitle.elements);
  assert.deepEqual(changes.map((change) => change.name), ['Slide 1, title', 'Slide 1, subtitle']);

  const old = deckOf(sampleBrief());
  const movedBox = { x: 0.05, y: 0.7, w: 0.9, h: 0.08 };
  element(old, 'el_1_2').bbox = movedBox;
  const kept = updated(old, longTitle);
  assert.deepEqual(element(kept.deck, 'el_1_2').bbox, movedBox);
  assert.deepEqual(kept.keptBoxNames, ['Slide 1, subtitle']);

  const retitled = deckOf(sampleBrief());
  element(retitled, 'el_1_1').text = 'The checkout team and its whole long week in review';
  assert.deepEqual(updated(retitled, newTestCount).keptBoxNames, []);
});

test('other slides, or other parts on a slide, are refused', () => {
  const old = deckOf(sampleBrief());
  const fewerSlides = deckOf(changedBrief((brief) => brief.slides.pop()));
  const otherParts = deckOf(changedBrief((brief) => (brief.slides[3] = { kind: 'closing', heading: 'The end' })));
  for (const [generated, message] of [[fewerSlides, /has 3 slides, but this video has 4/], [otherParts, /^Slide 4 has other parts/]] as const) {
    const result = updateDeck(old, generated);
    assert.ok(result.status === 'refused');
    assert.equal(result.issues[0]?.code, 'slides_differ');
    assert.match(result.issues[0]?.message ?? '', message);
  }
});

test('a chart is shown as values with their categories', () => {
  assert.equal(shownText(element(deckOf(sampleBrief()), 'el_3_2')), 'ms: Before 480, After 95');
});

test('code changed by hand is not replaced when only its language differs', () => {
  const old = deckOf(sampleBrief());
  element(old, 'el_4_2').text = 'retry(5)';
  const withLanguage = deckOf(changedBrief((brief) => (brief.slides[3] = { kind: 'code', heading: 'Retries', code: { text: 'retry(2)', language: 'TS', fact_ids: ['f_code'] } })));
  const result = updateDeck(old, withLanguage);
  assert.ok(result.status === 'refused');
  assert.deepEqual(result.issues.map((issue) => issue.code), ['hand_edit_conflict']);
});
