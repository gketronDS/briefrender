import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DeckReadError } from '../errors.ts';
import { codeCell, markdownCell, notebookBytes, printed } from '../testing/notebook.ts';
import { readNotebook } from './read-notebook.ts';

function refusal(bytes: Uint8Array): string {
  try {
    readNotebook(bytes);
  } catch (error) {
    assert.ok(error instanceof DeckReadError, String(error));
    return error.code;
  }
  assert.fail('the notebook was not refused');
}

test('cells are numbered from 1, and text saved as a list of lines is joined', () => {
  const cells = readNotebook(notebookBytes([markdownCell(['# A\n', 'text']), { cell_type: 'raw', source: 'x' }, codeCell('1 + 1', 3, [printed(['a\n', 'b'])])]));
  assert.deepEqual(cells[0], { kind: 'markdown', number: 1, source: '# A\ntext' });
  assert.deepEqual(cells[1], { kind: 'other', number: 2 });
  const code = cells[2];
  assert.ok(code?.kind === 'code');
  assert.deepEqual([code.number, code.runNumber, code.source], [3, 3, '1 + 1']);
  assert.deepEqual(code.outputs, [{ kind: 'stream', name: 'stdout', text: 'a\nb' }]);
});

test('a file that is not a version 4 notebook is refused with a reason', () => {
  assert.equal(refusal(new TextEncoder().encode('{"cells": [')), 'invalid_notebook');
  assert.equal(refusal(new Uint8Array([0x7b, 0xff, 0x7d])), 'invalid_notebook');
  assert.equal(refusal(notebookBytes([{ cell_type: 'code', source: 7 }])), 'invalid_notebook');
  assert.equal(refusal(new TextEncoder().encode('{"nbformat": 3, "worksheets": []}')), 'invalid_notebook');
});

test('an output of a kind this reader does not know is kept as unknown, not refused', () => {
  const [cell] = readNotebook(notebookBytes([codeCell('x', 1, [{ output_type: 'update_display_data' }])]));
  assert.ok(cell?.kind === 'code');
  assert.deepEqual(cell.outputs, [{ kind: 'unknown', type: 'update_display_data' }]);
});
