import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeCell, notebookBytes, PNG_BASE64, printed, result, shown } from '../testing/notebook.ts';
import { cellContent } from './output-content.ts';
import type { CellContent } from './output-content.ts';
import { readNotebook } from './read-notebook.ts';

function contentOf(outputs: object[]): CellContent {
  const [cell] = readNotebook(notebookBytes([codeCell('x', 1, outputs)]));
  assert.ok(cell?.kind === 'code');
  return cellContent(cell);
}

function texts(content: CellContent): string[] {
  return content.items.map((item) => (item.kind === 'text' ? item.text : '(picture)'));
}

test('printed pieces are joined, and colours, tabs and overwritten progress are cleaned', () => {
  const content = contentOf([printed('10%\r50%\r100%\n'), printed('\u001b[31mred\u001b[0m\na\tb\n')]);
  assert.deepEqual(texts(content), ['100%\nred\na       b']);
  assert.deepEqual(content.gaps, []);
});

test('a chart is taken as its picture, without the object names printed beside it', () => {
  const content = contentOf([result({ 'text/plain': '[<matplotlib.lines.Line2D at 0x7f>]' }), shown({ 'image/png': `${PNG_BASE64}\n`, 'text/plain': '<Figure size 640x480 with 1 Axes>' })]);
  assert.deepEqual(texts(content), ['(picture)']);
  assert.deepEqual(content.gaps, []);
});

test('a table is read from its plain text; its HTML is never read', () => {
  const content = contentOf([result({ 'text/html': '<table><script>alert(1)</script></table>', 'text/plain': '   a\n0  1' })]);
  assert.deepEqual(texts(content), ['   a\n0  1']);
});

test('an output that is only HTML, a script or a widget is left out and named', () => {
  const content = contentOf([shown({ 'text/html': '<b>1</b>', 'text/plain': '<IPython.core.display.HTML object>' }), shown({ 'application/javascript': 'x' })]);
  assert.deepEqual(content.items, []);
  assert.deepEqual(content.gaps.map((gap) => gap.code), ['output_unsupported', 'output_unsupported']);
  assert.match(content.gaps[0]?.reason ?? '', /text\/html/);
});

test('an error and warnings are named, and never become an output', () => {
  const content = contentOf([printed('careful', 'stderr'), { output_type: 'error', ename: 'ValueError', evalue: 'secret', traceback: ['secret'] }]);
  assert.deepEqual(content.items, []);
  assert.deepEqual(content.gaps.map((gap) => gap.code), ['warnings_left_out', 'cell_failed']);
  assert.ok(!JSON.stringify(content).includes('secret'));
});

test('a damaged, cut or enormous picture is left out and named', () => {
  const cut = Buffer.from(PNG_BASE64, 'base64').subarray(0, -6).toString('base64');
  const huge = Buffer.from(PNG_BASE64, 'base64');
  huge.writeUInt32BE(100_000, 16);
  for (const picture of ['not base64!', cut, huge.toString('base64'), 7]) {
    const content = contentOf([shown({ 'image/png': picture })]);
    assert.deepEqual(content.items, []);
    assert.deepEqual(content.gaps.map((gap) => gap.code), ['picture_unreadable']);
  }
});

test('a result beside a chart is kept, or named when it cannot be shown', () => {
  const chart = shown({ 'image/png': PNG_BASE64 });
  assert.deepEqual(texts(contentOf([chart, result({ 'text/plain': '      <lambda_0>  mean\ncost    12  15' })])), ['(picture)', '      <lambda_0>  mean\ncost    12  15']);
  const silent = contentOf([chart, shown({ 'text/html': '<b>1</b>', 'text/plain': '<IPython.core.display.HTML object>' }), shown({ 'image/svg+xml': '<svg/>', 'text/plain': '<Figure size 1x1>' })]);
  assert.deepEqual(silent.gaps.map((gap) => gap.code), ['output_unsupported', 'output_unsupported']);
  const plotCalls = contentOf([result({ 'text/plain': "Text(0.5, 1.0, 'Sales')" }), result({ 'text/plain': '(array([1., 2.]),\n array([0., 1.]),\n <BarContainer object of 10 artists>)' }), chart]);
  assert.deepEqual([texts(plotCalls), plotCalls.gaps], [['(picture)'], []]);
});

test('a picture in another format is named, and its text form is not shown in its place', () => {
  const content = contentOf([shown({ 'image/jpeg': 'x', 'text/plain': 'Chart()' }), shown({ 'application/vnd.plotly.v1+json': {}, 'text/plain': 'Figure({})' })]);
  assert.deepEqual([content.items, content.gaps.map((gap) => gap.code)], [[], ['output_unsupported', 'output_unsupported']]);
});

test('warnings between prints do not split what was printed', () => {
  const content = contentOf([printed('a\n'), printed('careful', 'stderr'), printed('b\n')]);
  assert.deepEqual(texts(content), ['a\nb']);
});

test('a table that is saved only as HTML is read, each one as a result of its own', () => {
  const name = "<class 'statsmodels.iolib.summary.Summary'>";
  const html = '<table><tr><th>R-squared:</th><td>0.31</td></tr></table><table><tr><th>x</th><td>2.5</td></tr></table>Notes: y';
  const content = contentOf([result({ 'text/html': html, 'text/latex': 'z', 'text/plain': `${name}\n"""\n   OLS\n"""` }), result({ 'text/html': html, 'text/plain': name })]);
  assert.deepEqual(texts(content).slice(-2), ['R-squared:  0.31', 'x  2.5']);
  assert.deepEqual(content.gaps.map((gap) => gap.code), ['text_beside_table_left_out']);
});

test('a result that only mentions an object is kept beside a chart', () => {
  const chart = shown({ 'image/png': PNG_BASE64 });
  const text = "{'model': <sklearn.LinearRegression object at 0x7f1>, 'accuracy': 0.93}";
  assert.deepEqual(texts(contentOf([chart, result({ 'text/plain': text })])), ['(picture)', text]);
});

test('every picture output counts, also one that cannot be used', () => {
  assert.equal(contentOf([shown({ 'image/png': 'broken!' }), shown({ 'image/svg+xml': '<svg/>' }), shown({ 'image/png': PNG_BASE64 })]).pictureCount, 3);
});
