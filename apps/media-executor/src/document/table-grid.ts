// Collects a table's cells into rows of equal columns. A cell that covers several rows is written
// in each of them, and one that covers several columns leaves the others empty, so that no value
// ends up under another column's name.
const MAX_ROWS = 5_000;
const MAX_COLUMNS = 100;
// All cells together. A long text in a cell that covers a thousand rows would fill the memory.
const MAX_CHARACTERS = 2_000_000;

interface CoveringCell {
  text: string;
  rowsLeft: number;
}

export class TableGrid {
  readonly rows: string[][] = [];
  // For each column, the cell from a row above that still covers it.
  #covering: (CoveringCell | undefined)[] = [];
  #isFull = false;
  #isCut = false;
  #characters = 0;

  // Whether text was left out because the table is too large.
  get isCut(): boolean {
    return this.#isCut;
  }

  startRow(): void {
    this.#fillCovered(Infinity);
    this.#isFull = this.rows.length >= MAX_ROWS;
    if (!this.#isFull) {
      this.rows.push([]);
    }
  }

  addCell(text: string, columnSpan = 1, rowSpan = 1): void {
    const row = this.rows.at(-1);
    if (row === undefined || this.#isFull) {
      this.#isCut ||= text !== '';
      return;
    }
    this.#fillCovered(row.length);
    this.#isCut ||= text !== '' && row.length >= MAX_COLUMNS;
    for (let covered = 0; covered < columnSpan && row.length < MAX_COLUMNS; covered += 1) {
      const shown = covered === 0 ? text : '';
      if (rowSpan > 1) {
        this.#covering[row.length] = { text: shown, rowsLeft: rowSpan - 1 };
      }
      this.#put(row, shown);
    }
  }

  finished(): string[][] {
    this.#fillCovered(Infinity);
    const width = Math.max(0, ...this.rows.map((row) => row.length));
    const filled = this.rows.filter((row) => row.some((cell) => cell.trim() !== ''));
    return filled.map((row) => [...row, ...Array<string>(width - row.length).fill('')]);
  }

  // Writes the covering cells that come next in the last row: only those that touch its end, or,
  // at the end of the row, all that are left.
  #fillCovered(from: number): void {
    const row = this.rows.at(-1);
    if (row === undefined || this.#isFull) {
      return;
    }
    const isRowEnd = from === Infinity;
    while (row.length < this.#covering.length) {
      const cell = this.#covering[row.length];
      const covers = cell !== undefined && cell.rowsLeft > 0;
      if (!covers && !isRowEnd) {
        return;
      }
      if (covers) {
        cell.rowsLeft -= 1;
      }
      this.#put(row, covers ? cell.text : '');
    }
  }

  #put(row: string[], text: string): void {
    this.#characters += text.length;
    const fits = this.#characters <= MAX_CHARACTERS;
    this.#isCut ||= !fits;
    row.push(fits ? text : '');
  }
}
