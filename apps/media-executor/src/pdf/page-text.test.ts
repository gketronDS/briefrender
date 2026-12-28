import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pageRegions, readPageLayouts } from './page-text.ts';
import type { TextBlock } from './page-text.ts';

const word = (text: string, left: number, top: number): string => `<word xMin="${left}" yMin="${top}" xMax="${left + 50}" yMax="${top + 10}">${text}</word>`;
const page = (blocks: string): string => `<page width="200.0" height="100.0"><flow>${blocks}</flow></page>`;
const file = (pages: string): string => `<!DOCTYPE html><html><head><title>&lt;x&gt;</title></head><body><doc>${pages}</doc></body></html>`;

test('reads each block as one text, with its place as a fraction of the page', () => {
  const blocks = `<block><line>${word('Sales', 0, 10)}${word('&lt;b&gt;', 50, 10)}</line><line>${word('rose.', 0, 20)}</line></block>`;
  assert.deepEqual(readPageLayouts(file(page(blocks)), [0]), [[{ text: 'Sales <b> rose.', left: 0, top: 0.1, right: 0.5, bottom: 0.3 }]]);
});

test('a word broken at the end of a line keeps its hyphen and gets no space', () => {
  const blocks = `<block><line>${word('well-', 0, 10)}</line><line>${word('known', 0, 20)}</line></block>`;
  assert.equal(readPageLayouts(file(page(blocks)), [0])[0]?.[0]?.text, 'well-known');
});

test('on a page turned on its side, width and height change places', () => {
  const blocks = `<block><line>${word('a', 50, 100)}</line></block>`;
  assert.deepEqual(readPageLayouts(file(page(blocks)), [90]), [[{ text: 'a', left: 0.5, top: 0.5, right: 1, bottom: 0.55 }]]);
});

test('words that lie outside the visible page are left out', () => {
  const blocks = `<block><line>${word('seen', 0, 10)}${word('unseen', 300, 10)}</line></block>`;
  assert.equal(readPageLayouts(file(page(blocks)), [0])[0]?.[0]?.text, 'seen');
});

test('control characters in a text do not make the file unreadable', () => {
  assert.equal(readPageLayouts(file(page(`<block><line>${word('a\u0001b\ufffe', 0, 10)}</line></block>`)), [0])[0]?.[0]?.text, 'ab');
});

test('an unexpected layout file is refused', () => {
  assert.throws(() => readPageLayouts('<html></html>', [0]), { code: 'invalid_pdf' });
  assert.throws(() => readPageLayouts(file(page('')), [0, 0]), { code: 'invalid_pdf' });
  assert.throws(() => readPageLayouts(file(page('<block>')), [0]), { code: 'invalid_pdf' });
});

const block = (text: string, top: number, bottom: number): TextBlock => ({ text, left: 0.1, right: 0.9, top, bottom });

test('at most five regions are left, the nearest neighbours joined, and no text is lost', () => {
  const blocks = [block('a', 0.1, 0.12), block('b', 0.13, 0.15), block('c', 0.3, 0.32), block('d', 0.5, 0.52), block('e', 0.6, 0.62), block('f', 0.8, 0.82)];
  assert.deepEqual(pageRegions(blocks).map((region) => region.text), ['a\nb', 'c', 'd', 'e', 'f']);
  assert.deepEqual(pageRegions(blocks)[0], block('a\nb', 0.1, 0.15));
});

test('a page number is not a region; the same number in the middle of the page is', () => {
  const blocks = [block('7', 0.02, 0.04), block('42', 0.5, 0.6), block('Page 3 of 9', 0.95, 0.97), block('Total 3', 0.95, 0.97)];
  assert.deepEqual(pageRegions(blocks).map((region) => region.text), ['42', 'Total 3']);
});

test('a page of thousands of blocks is still joined quickly', () => {
  const blocks = Array.from({ length: 5_000 }, (_, index) => block(`t${index}`, index / 5_000, (index + 1) / 5_000));
  const start = performance.now();
  assert.equal(pageRegions(blocks).length, 5);
  assert.ok(performance.now() - start < 2_000);
});

test('a turn that is not a quarter turn does not swap the sides', () => {
  const blocks = `<block><line>${word('a', 100, 50)}</line></block>`;
  assert.equal(readPageLayouts(file(page(blocks)), [45])[0]?.[0]?.top, 0.5);
});

test('a large number at the edge of a page is a text, not a page number', () => {
  assert.equal(pageRegions([block('2024', 0.02, 0.06)]).length, 1);
});
