import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDeck } from './deck.ts';
import { citableElementIds, sourceGaps } from './source-gaps.ts';

function deckWith(source: Record<string, unknown>, citable?: boolean) {
  const element = { id: 'el_1_1', kind: 'text', bbox: { x: 0, y: 0, w: 0.1, h: 0.1 }, content_hash: 'x', text: 'A small text.', citable };
  return parseDeck({ id: 'deck_1', source, units: [], elements: { el_1_1: element } });
}

test('a deck that records no gaps has none', () => {
  assert.deepEqual(sourceGaps(deckWith({ format: 'pptx' })), []);
});

test('the recorded gaps are read back, and a damaged list is refused', () => {
  const gap = { place: 'cell 2', code: 'cell_not_run', reason: 'cell 2 was not run' };
  assert.deepEqual(sourceGaps(deckWith({ gaps: [gap] })), [gap]);
  assert.throws(() => sourceGaps(deckWith({ gaps: 'none' })));
});

test('only an element marked citable is listed', () => {
  assert.deepEqual(citableElementIds(deckWith({}, true)), ['el_1_1']);
  assert.deepEqual(citableElementIds(deckWith({}, false)), []);
  assert.deepEqual(citableElementIds(deckWith({})), []);
});
