import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeCell, notebookBytes, printed } from '../testing/notebook.ts';
import { readNotebook } from './read-notebook.ts';
import { runOrderGaps } from './run-order.ts';

const out = [printed('1')];

function codes(cells: object[]): string[] {
  return runOrderGaps(readNotebook(notebookBytes(cells))).map((gap) => `${gap.place}: ${gap.code}`);
}

test('cells run from top to bottom have no gaps', () => {
  assert.deepEqual(codes([codeCell('a', 1), codeCell('b', 2, out), codeCell('c', 7, out)]), []);
});

test('an output made before a cell above it was run again may be out of date', () => {
  assert.deepEqual(codes([codeCell('a', 5), codeCell('b', 2, out), codeCell('c', 3), codeCell('d', 6, out)]), ['cell 2: output_may_be_stale']);
  const [gap] = runOrderGaps(readNotebook(notebookBytes([codeCell('a', 5), codeCell('b', 2, out)])));
  assert.match(gap?.reason ?? '', /cell 1, above it, was run after it/);
});

test('a cell that was never run is named, an empty one is not', () => {
  assert.deepEqual(codes([codeCell('a', null), codeCell('  ', null), codeCell('b', 1, out)]), ['cell 1: cell_not_run']);
});

test('an output with no run number has an unknown place in the order', () => {
  assert.deepEqual(codes([codeCell('a', null, out)]), ['cell 1: run_order_unknown']);
});

test('two cells with the same run number come from different sessions', () => {
  assert.deepEqual(codes([codeCell('a', 1), codeCell('b', 2), codeCell('c', 2, out)]), ['cell 3: run_order_unknown']);
});

test('an output under an empty cell has lost its code', () => {
  assert.deepEqual(codes([codeCell('', null, out)]), ['cell 1: run_order_unknown']);
});
