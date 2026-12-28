import assert from 'node:assert/strict';
import { test } from 'node:test';
import { htmlTables } from './html-table.ts';

test('a table becomes lines with columns under each other, its caption first', () => {
  const html = '<table class="simpletable"><caption>OLS Results</caption>\n<tr><td></td> <th>coef</th> <th>P>|t|</th></tr>\n<tr><th>const</th> <td>   10.5</td> <td> 0.000</td></tr></table>';
  assert.deepEqual(htmlTables(html), { tables: ['OLS Results\n       coef  P>|t|\nconst  10.5  0.000'], hasOtherText: false });
});

test('each table is a text of its own, and words outside tables are reported', () => {
  assert.deepEqual(htmlTables('<table><tr><td>1</td></tr></table><br/>Notes: x<table><tr><td>2</td></tr></table>'), { tables: ['1', '2'], hasOtherText: true });
});

test('styles, scripts and tags are never part of the text; signs are decoded once', () => {
  const html = '<style>#a {x: 1}</style><table><tr><td><b>a &amp;lt; b</b><script>alert("<td>x</td>")</script></td><td>&#x27;c&#39;&nbsp;</td></tr></table>';
  assert.deepEqual(htmlTables(html), { tables: ["a &lt; b  'c'"], hasOtherText: false });
});

test('a cell over several columns or rows keeps the others in their places', () => {
  const html = '<table><tr><th rowspan="2">A</th><th colspan="2">B</th></tr><tr><td>1</td><td>2</td></tr></table>';
  assert.deepEqual(htmlTables(html).tables, ['A  B\n   1  2']);
});

test('tags left open, and a hostile file, are no problem', () => {
  assert.deepEqual(htmlTables('<table><tr><td>1<td>2<tr><td>3').tables, ['1  2\n3']);
  const start = performance.now();
  htmlTables('<'.repeat(1_000_000));
  htmlTables('<table>'.repeat(200_000));
  htmlTables(`<table>${'<tr><td colspan="999999999" rowspan="999999999">x'.repeat(100_000)}`);
  assert.ok(performance.now() - start < 3_000);
});

test('HTML without a table gives nothing', () => {
  assert.deepEqual(htmlTables('<div>words</div>').tables, []);
});

test('raised signs and blocks in a cell do not run together', () => {
  assert.deepEqual(htmlTables('<table><tr><td>10<sup>6</sup></td><td><p>1</p><p>2</p></td><td>x<b>y</b></td></tr></table>').tables, ['10^6  1 2  xy']);
});

test('a long word after "<" takes no noticeable time, and tables past the tenth are reported', () => {
  const start = performance.now();
  htmlTables(`<${'a'.repeat(2_000_000)}`);
  assert.ok(performance.now() - start < 1_000);
  const many = htmlTables('<table><tr><td>1</td></tr></table>'.repeat(11));
  assert.deepEqual([many.tables.length, many.hasOtherText], [10, true]);
});

test('raised signs stay apart from what follows, and blocks from each other', () => {
  const cells = ['10<sup>6</sup>5', 'x<sup>a+b</sup>', '10<sup>6', '<h4>1</h4><h4>2</h4>', '<dt>3</dt><dd>4</dd>'];
  assert.deepEqual(htmlTables(`<table><tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr></table>`).tables, ['10^6 5  x^(a+b)  10^6  1 2  3 4']);
});
