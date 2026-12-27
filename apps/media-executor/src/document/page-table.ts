// One table of a web page while it is read. Many tables hold data, but some only arrange the page:
// those with a single row or column, with other tables in their cells, or with a heading and its
// text in one cell. Of these the cells' contents are kept one after another, as if there were no table.
import type { Block } from './blocks.ts';
import { TableGrid } from './table-grid.ts';

interface PageCell {
  columnSpan: number;
  rowSpan: number;
  blocks: Block[];
}

export class PageTable {
  readonly #rows: PageCell[][] = [];
  #openCell: PageCell | null = null;

  startRow(): void {
    this.#openCell = null;
    this.#rows.push([]);
  }

  startCell(columnSpan: number, rowSpan: number): void {
    if (this.#rows.length === 0) {
      this.#rows.push([]);
    }
    this.#openCell = { columnSpan, rowSpan, blocks: [] };
    this.#rows.at(-1)?.push(this.#openCell);
  }

  endCell(): void {
    this.#openCell = null;
  }

  // False when no cell is open: the text belongs to the page around the table, as a caption does.
  addToCell(block: Block): boolean {
    this.#openCell?.blocks.push(block);
    return this.#openCell !== null;
  }

  finished(): { blocks: Block[]; isCut: boolean } {
    const cells = this.#rows.flat();
    const contents = cells.flatMap((cell) => cell.blocks);
    if (cells.some(arrangesPage)) {
      return { blocks: contents, isCut: false };
    }
    const grid = new TableGrid();
    for (const row of this.#rows) {
      grid.startRow();
      for (const cell of row) {
        grid.addCell(cell.blocks.map(textOf).join(' '), cell.columnSpan, cell.rowSpan);
      }
    }
    const rows = grid.finished();
    const isRealTable = rows.length >= 2 && (rows[0]?.length ?? 0) >= 2;
    return isRealTable ? { blocks: [{ kind: 'table', rows }], isCut: grid.isCut } : { blocks: contents, isCut: false };
  }
}

function arrangesPage({ blocks }: PageCell): boolean {
  const hasHeadedText = blocks.length > 1 && blocks.some((block) => block.kind === 'heading');
  return hasHeadedText || blocks.some((block) => block.kind === 'table');
}

function textOf(block: Block): string {
  return block.kind === 'table' ? '' : block.text;
}
