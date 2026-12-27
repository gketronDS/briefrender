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
