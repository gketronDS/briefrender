import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markdownSections } from './markdown-text.ts';

test('headings split a cell into sections, and wrapped lines become one paragraph', () => {
  const sections = markdownSections('intro\n\n# Sales\nFirst line\nsecond line\n\nNext.\n## Costs ##\n- one\n* two\n1. three');
  assert.deepEqual(sections, [
    { heading: null, level: 0, paragraphs: ['intro'], pictureCount: 0 },
    { heading: 'Sales', level: 1, paragraphs: ['First line second line', 'Next.'], pictureCount: 0 },
    { heading: 'Costs', level: 2, paragraphs: ['• one', '• two', '1. three'], pictureCount: 0 },
  ]);
});

test('marks, links and HTML are reduced to their words, and pictures are counted', () => {
  const [section] = markdownSections('**Bold** and `code_name` in [a link](https://x.test/a_b)<br>ok <script>x</script> 3 < 4 ![alt](attachment:a.png)');
  assert.deepEqual(section?.paragraphs, ['Bold and code_name in a link ok x 3 < 4']);
  assert.equal(section?.pictureCount, 1);
});

test('names and sums with underscores and stars keep them', () => {
  const [section] = markdownSections('use total_sales_net and 2 * 3 * 4');
  assert.deepEqual(section?.paragraphs, ['use total_sales_net and 2 * 3 * 4']);
});

test('a # in a block of code is not a heading, and its lines are kept apart', () => {
  const [section, ...others] = markdownSections('```\n# comment\nx = 1\n```\n| a | b |\n|---|:-:|\n| 1 | 2 |');
  assert.deepEqual(section?.paragraphs, ['# comment', 'x = 1', 'a | b', '1 | 2']);
  assert.deepEqual(others, []);
});

test('a long hostile line takes no noticeable time', () => {
  const start = Date.now();
  for (const text of ['<'.repeat(200_000), '['.repeat(200_000), '!['.repeat(100_000), '**'.repeat(100_000), '`'.repeat(200_000)]) {
    markdownSections(text);
  }
  assert.ok(Date.now() - start < 2_000);
});
