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

function paragraphsOf(source: string): string[] {
  return markdownSections(source).flatMap((section) => section.paragraphs);
}

test('an empty table cell keeps its place, and a table needs no outer lines', () => {
  assert.deepEqual(paragraphsOf('| Quarter | Target | Actual |\n|---|---|---|\n| Q1 | | 5 |'), ['Quarter | Target | Actual', 'Q1 | – | 5']);
  assert.deepEqual(paragraphsOf('a | b\n--- | ---\n1 | \n\nx | y'), ['a | b', '1 | –', 'x | y']);
});

test('signs of comparison and code are not taken for HTML or marks', () => {
  assert.deepEqual(paragraphsOf('if p<alpha and q>beta then `List<String>` and `a*b*c` or \\*x\\*<br/>end'), ['if p<alpha and q>beta then List<String> and a*b*c or *x* end']);
});

test('a tab in a block of code stays a gap, and a fence ends only with its own marks', () => {
  assert.deepEqual(paragraphsOf('````\n1\t2\n```\n# no heading\n````\nafter'), ['1    2', '```', '# no heading', 'after']);
});

test('headings underlined with = or - are headings, and a line on its own is nothing', () => {
  const sections = markdownSections('Title\n=====\ntext\n\n---\n\nPart\n---\n#\nmore');
  assert.deepEqual(sections.map((section) => [section.heading, section.level, section.paragraphs]), [['Title', 1, ['text']], ['Part', 2, []], ['', 1, ['more']]]);
});

test('pictures given by a name or with brackets in their address are counted too', () => {
  const [section] = markdownSections('see ![a][ref] and ![b](x_(1).png)');
  assert.deepEqual([section?.paragraphs, section?.pictureCount], [['see and'], 2]);
});

test('formulas in dollar signs become text, amounts of money stay', () => {
  assert.deepEqual(paragraphsOf('the effect $\\beta_1$ and $x_i$ cost $5 and $10'), ['the effect β_1 and x_i cost $5 and $10']);
  assert.deepEqual(paragraphsOf('before\n$$\ny_i = \\beta X_i\n+ \\tau D_i\n$$\nafter $$ a*b*c $$'), ['before', 'y_i = β X_i + τ D_i', 'after a*b*c']);
  assert.deepEqual(paragraphsOf('$$ \\foo{x} $$'), ['$$ \\foo{x} $$']);
});

test('a formula of several lines ends at its own mark, and an unclosed one is ordinary text', () => {
  const sections = markdownSections('$$\n\\begin{aligned}\nx &= 1 \\\\\ny &= 2\n\\end{aligned}\n$$\nRose 5%.\n# Costs\n![p](a.png)\n- fell by 3');
  assert.deepEqual(sections.map((section) => section.paragraphs), [['x = 1; y = 2', 'Rose 5%.'], ['• fell by 3']]);
  assert.equal(sections[1]?.pictureCount, 1);
  assert.deepEqual(paragraphsOf('$$\nx\n\n- a'), ['$$ x', '• a']);
  assert.deepEqual(paragraphsOf('$$\nx = 1\n$$ where x is small'), ['x = 1', 'where x is small']);
});

test('raised and lowered signs keep their place, and comparisons are not tags', () => {
  assert.deepEqual(paragraphsOf('10<sup>6</sup> and H<sub>2</sub>O, if a<b and c>d then <b class="x">stop</b>'), ['10^6 and H_2 O, if a<b and c>d then stop']);
});

test('code in one line with three marks is no fence, and code beside money is kept', () => {
  assert.deepEqual(paragraphsOf('```result = 5```\nnext'), ['result = 5 next']);
  assert.deepEqual(paragraphsOf('$5 for `basic`, and 10$'), ['$5 for basic, and 10$']);
});

test('a forgotten formula mark takes nothing that follows an empty line', () => {
  const sections = markdownSections('$$\ny = 1\n\nRevenue rose 5%.\n# Costs\n![p](a.png)\n$$z=2$$');
  assert.deepEqual(sections.map((section) => section.heading), [null, 'Costs']);
  assert.equal(sections[0]?.paragraphs.at(-1), 'Revenue rose 5%.');
  assert.deepEqual([sections[1]?.pictureCount, sections[1]?.paragraphs], [1, ['z=2']]);
});

test('a picture after a formula is counted', () => {
  assert.equal(markdownSections('$$x=1$$ ![p](a.png)')[0]?.pictureCount, 1);
});

test('raised signs with other tags in or on them keep their place', () => {
  assert.deepEqual(paragraphsOf('10<sup><b>6</b></sup> and 10<sup class="e">6</sup>5 and x<sup>a+b</sup>'), ['10^6 and 10^6 5 and x^(a+b)']);
  assert.deepEqual(paragraphsOf('<details open>5</details>'), ['5']);
});
