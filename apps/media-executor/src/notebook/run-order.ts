// Whether a notebook's saved outputs can still be true. Cells can be run in any order, so an
// output may show data that a cell above it has changed since. Only the run numbers can tell; a
// cell that was edited but not run again leaves no trace in the file.
import type { SourceGap } from '../../../../packages/contracts/src/source-gaps.ts';
import type { CodeCell, NotebookCell } from './read-notebook.ts';

export function runOrderGaps(cells: NotebookCell[]): SourceGap[] {
  const gaps: SourceGap[] = [];
  // The cell with the highest run number so far, going down the notebook.
  let latestRun: { cellNumber: number; runNumber: number } | null = null;
  const seenRunNumbers = new Set<number>();
  for (const cell of cells) {
    if (cell.kind !== 'code' || (cell.source.trim() === '' && cell.outputs.length === 0)) {
      continue;
    }
    const isRepeated = cell.runNumber !== null && seenRunNumbers.has(cell.runNumber);
    const gap = isRepeated && cell.outputs.length > 0 ? repeatedNumberGap(cell) : runGap(cell, latestRun);
    if (cell.runNumber !== null) {
      seenRunNumbers.add(cell.runNumber);
    }
    if (gap !== null) {
      gaps.push(gap);
    }
    if (cell.runNumber !== null && (latestRun === null || cell.runNumber > latestRun.runNumber)) {
      latestRun = { cellNumber: cell.number, runNumber: cell.runNumber };
    }
  }
  return gaps;
}

// Numbers are given once per session, so the same one twice means two sessions, whose order the
// numbers cannot tell.
function repeatedNumberGap(cell: CodeCell): SourceGap {
  const place = `cell ${cell.number}`;
  return { place, code: 'run_order_unknown', reason: `${place} has the same run number as a cell above it, so they were not run in one go and nobody can tell whether its output is up to date` };
}

function runGap(cell: CodeCell, latestRun: { cellNumber: number; runNumber: number } | null): SourceGap | null {
  const place = `cell ${cell.number}`;
  const hasOutput = cell.outputs.length > 0;
  if (cell.runNumber === null) {
    return hasOutput
      ? { place, code: 'run_order_unknown', reason: `${place} has an output but no run number, so nobody can tell whether it is up to date` }
      : { place, code: 'cell_not_run', reason: `${place} was not run, so it has no result` };
  }
  if (hasOutput && latestRun !== null && latestRun.runNumber > cell.runNumber) {
    return { place, code: 'output_may_be_stale', reason: `the output of ${place} may be out of date: cell ${latestRun.cellNumber}, above it, was run after it` };
  }
  return null;
}
