// Turns a position in words into a place on the page, and back. The words move up at a speed that
// brings each line to the reading line when its first word is due. So a line with few words passes
// faster than a full one, and the pace in words stays even.

interface LineBox {
  top: number;
  bottom: number;
}

// Where the browser has put a word. One that is too long for a line fills several.
export interface WordBox {
  firstLine: LineBox;
  lastLine: LineBox;
}

// When `position` words are spoken, the height `offset` of the text stands at the reading line.
export interface ReadingStop {
  position: number;
  offset: number;
}

function middleOf(line: LineBox): number {
  return (line.top + line.bottom) / 2;
}

export function stopsOfWords(words: WordBox[]): ReadingStop[] {
  const stops: ReadingStop[] = [];
  let currentLine: LineBox | null = null;
  words.forEach(({ firstLine }, index) => {
    // Letters of another script can stand a little higher or lower in the same line, so the tops of
    // the words are not compared.
    if (currentLine === null || middleOf(firstLine) > currentLine.bottom) {
      stops.push({ position: index, offset: middleOf(firstLine) });
      currentLine = firstLine;
    }
  });
  const lastWord = words.at(-1);
  if (lastWord !== undefined) {
    const { lastLine } = lastWord;
    const lineHeight = lastLine.bottom - lastLine.top;
    stops.push({ position: words.length, offset: middleOf(lastLine) + lineHeight });
  }
  return stops;
}

// Follows the straight pieces between the stops: from a value of `from` to the value of `to`.
function follow(stops: ReadingStop[], from: keyof ReadingStop, to: keyof ReadingStop, value: number): number {
  const next = stops.findIndex((stop) => stop[from] > value);
  const before = stops[next - 1];
  const after = stops[next];
  if (before === undefined || after === undefined) {
    // In front of the first stop, or behind the last one.
    const nearest = next === 0 ? stops[0] : stops.at(-1);
    return nearest?.[to] ?? 0;
  }
  const share = (value - before[from]) / (after[from] - before[from]);
  return before[to] + share * (after[to] - before[to]);
}

export function offsetAt(stops: ReadingStop[], position: number): number {
  return follow(stops, 'position', 'offset', position);
}

export function positionAt(stops: ReadingStop[], offset: number): number {
  return follow(stops, 'offset', 'position', offset);
}

// The position of the first word of the line that is being read.
export function lineStartAt(stops: ReadingStop[], position: number): number {
  const lines = stops.slice(0, -1);
  return lines.findLast((line) => line.position <= position)?.position ?? 0;
}
