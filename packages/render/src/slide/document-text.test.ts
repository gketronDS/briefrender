import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DeckBrandSchema, VisualElementSchema } from '../../../contracts/src/deck.ts';
import { drawUnit, frameRect } from './draw-unit.ts';
import { clippedToRoom, pagesOfText } from './document-text.ts';
import { layOutText, roomFor } from './layout.ts';
import { breakLines } from './text-fit.ts';

const brand = DeckBrandSchema.parse({
  name: 'b',
  colors: { background: '#FFFFFF', text: '#17202A', accent: '#1F5FBF', muted: '#5D6975' },
  font_family: 'Liberation Sans',
});
const body = roomFor('body', brand.font_family);
const heading = roomFor('heading', brand.font_family);

function drawingStatus(headingText: string, bodyText: string): string {
  const elements = layOutText(headingText, bodyText).map((placed, index) =>
    VisualElementSchema.parse({ id: `el_1_${index}`, kind: 'text', role: placed.role, bbox: frameRect(placed.box), content_hash: '', text: 'text' in placed ? placed.text : null }),
  );
  const result = drawUnit(elements, brand, new Map());
  return result.status === 'drawn' ? 'drawn' : JSON.stringify(result.problems);
}

test('a text that fits is not changed', () => {
  assert.equal(clippedToRoom('Revenue by month', heading), 'Revenue by month');
  assert.deepEqual(pagesOfText(['One.', 'Two.'], body), ['One.\nTwo.']);
  assert.deepEqual(pagesOfText([], body), []);
});

test('a text that is too long is cut after a word, and the cut is shown', () => {
  const clipped = clippedToRoom('Revenue grew again '.repeat(30).trim(), heading);
  assert.match(clipped, /^(Revenue|grew|again| )+…$/);
  assert.ok((breakLines(clipped, heading.measure)?.length ?? 99) <= heading.maxLines);
});

test('a single word wider than its room is cut inside the word', () => {
  const clipped = clippedToRoom('W'.repeat(400), heading);
  assert.match(clipped, /^W+…$/);
  assert.equal(drawingStatus(clipped, 'x'), 'drawn');
});

test('a long text goes over several pages, all of which can be drawn, and no word is lost', () => {
  const paragraphs = Array.from({ length: 9 }, (_, index) => `Paragraph ${index + 1} says something. `.repeat(12).trim());
  const pages = pagesOfText(paragraphs, body);
  assert.ok(pages.length > 1);
  for (const page of pages) {
    assert.equal(drawingStatus('Notes', page), 'drawn');
  }
  assert.equal(pages.join(' ').replace(/\s+/g, ' '), paragraphs.join(' '));
});

test('a paragraph longer than a page is cut between sentences where it can be', () => {
  const pages = pagesOfText(['A sentence of a few words here. '.repeat(80).trim()], body);
  assert.ok(pages.length > 1);
  for (const page of pages) {
    assert.match(page, /\.$/);
  }
});

test('a word too wide for the page is shortened, so the page can still be drawn', () => {
  const [page] = pagesOfText([`See https://example.com/${'W'.repeat(300)} for more.`], body);
  assert.ok(page !== undefined && page.includes('…'));
  assert.equal(drawingStatus('Notes', page), 'drawn');
});

test('a very long paragraph takes time in proportion, and stops at the number of pages wanted', () => {
  const start = performance.now();
  assert.equal(pagesOfText(['A few words here. '.repeat(500_000)], body, 200).length, 200);
  assert.ok(performance.now() - start < 5_000);
});

test('after something too wide for the room, the text goes on', () => {
  const pages = pagesOfText([`${'https://example.test/'.repeat(20)} – the loss was 12 percent. Costs fell by 3 percent.`], body);
  assert.match(pages.join(' '), /the loss was 12 percent\. Costs fell by 3 percent\./);
  for (const page of pages) {
    assert.equal(drawingStatus('Notes', page), 'drawn');
  }
});
