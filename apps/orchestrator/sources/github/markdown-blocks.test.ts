import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMarkdownBlocks } from './markdown-blocks.ts';

const linesOf = (text: string) => readMarkdownBlocks(text).map(({ kind, firstLine, lastLine }) => [kind, firstLine, lastLine]);

test('every block keeps its own lines, its line numbers and the headings above it', () => {
  const text = ['# Kiln', '', 'Kiln fires pots.', 'It is small.', '', '## Use', '', '```sh', '# not a heading', 'kiln fire', '```', '', '| a | b |', '| - | - |', '| 1 | 2 |', '## Parts', '- one', '', '- two'].join('\n');
  const blocks = readMarkdownBlocks(text);
  assert.deepEqual(blocks.map(({ kind, headings, firstLine, lastLine }) => ({ kind, headings, firstLine, lastLine })), [
    { kind: 'text', headings: ['Kiln'], firstLine: 3, lastLine: 4 },
    { kind: 'code', headings: ['Kiln', 'Use'], firstLine: 8, lastLine: 11 },
    { kind: 'table', headings: ['Kiln', 'Use'], firstLine: 13, lastLine: 15 },
    { kind: 'list', headings: ['Kiln', 'Parts'], firstLine: 17, lastLine: 19 },
  ]);
  const lines = text.split('\n');
  for (const block of blocks) {
    assert.equal(block.text, lines.slice(block.firstLine - 1, block.lastLine).join('\n'));
  }
});

test('line numbers stay right after Windows line ends, front matter and a comment', () => {
  assert.deepEqual(linesOf('---\r\ntitle: x\r\n---\r\n<!-- one\r\n\r\ntwo -->\r\nHello there.\r\n'), [['text', 7, 7]]);
});

test('badges, pictures, rows of links and bare lead-ins are left out, but a tagline in HTML is kept', () => {
  assert.deepEqual(linesOf('[![build](https://example.com/b.svg)](https://example.com)\n\n![logo](logo.png)\n\n[docs]: https://example.com'), []);
  assert.deepEqual(linesOf('<div>\n<a href="x">Docs</a> · <a href="y">Report a bug or ask for a feature here</a>\n</div>'), []);
  assert.deepEqual(linesOf('<p align="center">Kiln fires your pots while you sleep at night.</p>'), [['text', 1, 1]]);
  assert.deepEqual(linesOf('Watch the film here:\n\n![film](film.png)'), []);
});

test('a sentence that announces a list is one block with it', () => {
  assert.deepEqual(linesOf('Run it like this:\n\n- at home\n- at work\n\nThen rest.'), [['list', 1, 4], ['text', 6, 6]]);
});

test('an underlined heading is a heading, and code that is never closed ends with the file', () => {
  assert.deepEqual(readMarkdownBlocks('Kiln\n====\n\nText here.')[0]?.headings, ['Kiln']);
  assert.deepEqual(linesOf('```\na\n\nb'), [['code', 1, 4]]);
});

test('a file made to be slow is read in a moment', () => {
  const started = performance.now();
  for (const piece of ['![', '<a ', '<!--', '[](', '| ', '- \n', '# [', '`']) {
    readMarkdownBlocks(piece.repeat(300_000 / piece.length));
  }
  assert.ok(performance.now() - started < 5_000);
});
