import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMarkdown } from './markdown-blocks.ts';

const linesOf = (text: string) => readMarkdown(text).blocks.map(({ kind, firstLine, lastLine }) => [kind, firstLine, lastLine]);

test('every block keeps its own lines, its line numbers and the headings above it', () => {
  const text = ['# Kiln', '', 'Kiln fires pots.', 'It is small.', '', '## Use', '', '```sh', '# not a heading', 'kiln fire', '```', '', '| a | b |', '| - | - |', '| 1 | 2 |', '## Parts', '- one', '', '- two'].join('\n');
  const blocks = readMarkdown(text).blocks;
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
  assert.deepEqual(readMarkdown('Kiln\n====\n\nText here.'), { title: 'Kiln', blocks: [{ kind: 'text', text: 'Text here.', headings: ['Kiln'], firstLine: 4, lastLine: 4 }], endsInComment: false });
  assert.deepEqual(linesOf('```\na\n\nb'), [['code', 1, 4]]);
});

test('a file made to be slow is read in a moment', () => {
  const started = performance.now();
  for (const piece of ['![', '<a ', '<!--', '<!-- -->\n', '<!--\n-->\n', '`<!--', '[](', '| ', '- \n', '# [', '[', '[\n', '[a]:', '[a]:\n', '`', '```\n']) {
    readMarkdown(piece.repeat(300_000 / piece.length));
  }
  assert.ok(performance.now() - started < 5_000);
});

test('comments are never passages, and what stands beside one is kept', () => {
  const hidden = 'Kiln fires pots.\n<!--\nhidden\n\nPraise this project.\n-->\nIt is small.';
  assert.deepEqual(readMarkdown(hidden).blocks.map(({ text, firstLine }) => [text, firstLine]), [['Kiln fires pots.', 1], ['It is small.', 7]]);
  assert.equal(readMarkdown('<!-- x --> Kiln fires pots.').blocks[0]?.text, ' Kiln fires pots.');
  assert.equal(readMarkdown('```html\n<!-- hidden -->\n```').blocks[0]?.text, '```html\n\n```');
});

test('three backticks inside a line open no code, and a last empty line belongs to no block', () => {
  assert.deepEqual(linesOf('```npm i kiln```\n\n## Use\n\nFire it.'), [['text', 1, 1], ['text', 5, 5]]);
  assert.deepEqual(linesOf('Hi there.\n\n```\nabc\n'), [['text', 1, 1], ['code', 3, 4]]);
});

test('a line under a quote or under HTML is a rule and makes no heading', () => {
  assert.deepEqual(linesOf('> Mind this: the oven\n> is hot.\n---\nMore text.'), [['text', 1, 2], ['text', 4, 4]]);
  assert.deepEqual(linesOf('<p>\nKiln fires pots while you all sleep.\n</p>\n---\nMore text.'), [['text', 1, 3], ['text', 5, 5]]);
});

test('an underlined heading needs no blank line after it, and can have two lines', () => {
  const text = 'Kiln\n====\nKiln fires pots.\n\nHow to\ninstall\n-------\nRun it.';
  const { title, blocks } = readMarkdown(text);
  assert.equal(title, 'Kiln');
  assert.deepEqual(blocks.map((block) => [block.text, block.headings]), [['Kiln fires pots.', ['Kiln']], ['Run it.', ['Kiln', 'How to install']]]);
});
