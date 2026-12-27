import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import { parseSourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import type { SourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import { FIXTURE_DECKS_DIR, FIXTURE_DECK_NAMES } from '../../media-executor/src/testing/fixture-decks.ts';
import { materialFromDeck } from './material-from-deck.ts';

const BOX = { x: 0, y: 0, w: 1, h: 1 };

function element(id: string, fields: Record<string, unknown>) {
  return { id, kind: 'text', bbox: BOX, content_hash: '0', ...fields };
}

function deckOf(source: Record<string, unknown>, units: Record<string, unknown>[], elements: ReturnType<typeof element>[]) {
  return parseDeck({
    id: 'deck_1',
    source: { filename: 'talk.pptx', sha256: 'b'.repeat(64), ...source },
    units: units.map((unit, index) => ({ id: `unit_${index + 1}`, index: index + 1, kind: 'slide', ...unit })),
    elements: Object.fromEntries(elements.map((entry) => [entry.id, entry])),
  });
}

function materialOf(deck: ReturnType<typeof parseDeck>): SourceMaterial {
  const made = materialFromDeck(deck);
  assert.equal(made.status, 'made');
  const reading = parseSourceMaterial(made.status === 'made' ? made.material : null);
  assert.equal(reading.status, 'valid', reading.status === 'refused' ? reading.reason : '');
  return (reading as { material: SourceMaterial }).material;
}

test('every recorded PowerPoint deck becomes valid source material', async () => {
  for (const name of FIXTURE_DECK_NAMES) {
    const deck = parseDeck(JSON.parse(await readFile(join(FIXTURE_DECKS_DIR, `${name}.deck.json`), 'utf8')));
    const material = materialOf(deck);
    assert.equal(material.kind, 'deck');
    assert.ok(material.passages.length > 0);
  }
});

test('a chart becomes the table behind it, so its numbers can be quoted', async () => {
  const deck = parseDeck(JSON.parse(await readFile(join(FIXTURE_DECKS_DIR, 'charts.deck.json'), 'utf8')));
  const chart = materialOf(deck).passages.find((passage) => passage.kind === 'table');
  assert.match(chart?.text ?? '', /\| Revenue \| Cost\nQ1 \| 10 \| 8\n/);
  assert.deepEqual(chart?.source, { kind: 'document', name: 'charts.pptx', locator: 'slide 1' });
});

test('the address of a linked file is kept, and one that is no https address is not', () => {
  const originOf = (url: string) => materialOf(deckOf({ format: 'pptx', url }, [{ element_ids: ['a'] }], [element('a', { text: 'Why' })])).origin.url;
  assert.equal(originOf('https://example.com/talk.pptx'), 'https://example.com/talk.pptx');
  assert.equal(originOf('javascript:alert(1)'), undefined);
});

test('speaker notes are read, with their own place', () => {
  const deck = deckOf({ format: 'pptx' }, [{ element_ids: ['a'], speaker_notes: 'Say why it matters.' }], [element('a', { text: 'Why' })]);
  const locators = materialOf(deck).passages.map((passage) => (passage.source.kind === 'document' ? passage.source.locator : ''));
  assert.deepEqual(locators, ['slide 1', 'slide 1, notes']);
});

test('a notebook part names its cell, stands under its heading, and its code notes are no source', () => {
  const deck = deckOf(
    { format: 'ipynb', filename: 'churn.ipynb', gaps: [{ place: 'cell 9', code: 'cell_not_run', reason: 'cell 9 was not run' }] },
    [{ kind: 'cell', element_ids: ['h', 'out'], speaker_notes: 'Code of cell 7, for context only: secret()' }],
    [
      element('h', { text: 'Results', role: 'heading', source_ref: { cell: 7 } }),
      element('out', { text: 'mean 0.42', kind: 'code_output', role: 'code', source_ref: { cell: 7 } }),
    ],
  );
  const material = materialOf(deck);
  assert.deepEqual(material.passages, [
    { id: 'p1', kind: 'result', section: ['Results'], text: 'mean 0.42', source: { kind: 'document', name: 'churn.ipynb', locator: 'cell 7' } },
  ]);
  assert.deepEqual(material.gaps, [{ place: 'cell 9', code: 'cell_not_run', reason: 'cell 9 was not run' }]);
});

test("a deck made from a brief is refused: its words are Briefrender's own", () => {
  const made = materialFromDeck(deckOf({ format: 'brief' }, [{ element_ids: ['a'] }], [element('a', { text: 'Hello' })]));
  assert.equal(made.status, 'refused');
});

test('a file without words is refused', () => {
  const made = materialFromDeck(deckOf({ format: 'pdf' }, [{ kind: 'page', element_ids: ['a'] }], [element('a', { text: '12' })]));
  assert.match(made.status === 'refused' ? made.reason : '', /no words that a story could use/);
});

test('a slide title that says something can be quoted, and a bare label cannot', () => {
  const titles = ['Revenue grew 12% in 2025', 'Our customers stay with us', 'Results'];
  const deck = deckOf({ format: 'pptx' }, titles.map((_, index) => ({ element_ids: [`t${index}`] })), titles.map((text, index) => element(`t${index}`, { text, role: 'title' })));
  assert.deepEqual(materialOf(deck).passages.map((passage) => passage.text), titles.slice(0, 2));
});
