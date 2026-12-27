// Fits the text of a document, which was not written for slides, into a slide's boxes. A brief
// is refused when a text is too long; a document cannot be, so its text goes over several slides
// and a heading is cut. A cut always shows as '…'.
import { breakLines } from './text-fit.ts';
import type { TextBoxMeasure } from './text-fit.ts';

export interface TextRoom {
  measure: TextBoxMeasure;
  maxLines: number;
}

const CUT_MARK = '…';
// Far more than any box holds; it bounds the work on a very long text.
const MAX_MEASURED_CHARACTERS = 2_000;

function fits(text: string, room: TextRoom): boolean {
  const lines = breakLines(text, room.measure);
  return lines !== null && lines.length <= room.maxLines;
}

// The text, or as much of its start as fits, cut after a word where one fits.
export function clippedToRoom(text: string, room: TextRoom): string {
  if (text.length <= MAX_MEASURED_CHARACTERS && fits(text, room)) {
    return text;
  }
  const characters = [...text].slice(0, MAX_MEASURED_CHARACTERS);
  const start = characters.slice(0, longestFit(characters, room)).join('');
  const lastSpace = start.trimEnd().lastIndexOf(' ');
  const wholeWords = lastSpace > 0 ? start.slice(0, lastSpace) : start;
  return `${wholeWords.trimEnd()}${CUT_MARK}`;
}

// How many characters fit together with the cut mark, found by halving the range.
function longestFit(characters: string[], room: TextRoom): number {
  let fitting = 0;
  let tooMany = characters.length + 1;
  while (tooMany - fitting > 1) {
    const middle = Math.floor((fitting + tooMany) / 2);
    if (fits(characters.slice(0, middle).join('') + CUT_MARK, room)) {
      fitting = middle;
    } else {
      tooMany = middle;
    }
  }
  return fitting;
}

// The paragraphs as pages, each of which fits the room; paragraphs on one page are separated by
// a line break.
export function pagesOfText(paragraphs: string[], room: TextRoom): string[] {
  const pages: string[] = [];
  let page: string[] = [];
  for (const paragraph of paragraphs) {
    for (const piece of piecesOfParagraph(withNarrowWords(paragraph, room), room)) {
      if (page.length > 0 && !fits([...page, piece].join('\n'), room)) {
        pages.push(page.join('\n'));
        page = [];
      }
      page.push(piece);
    }
  }
  return page.length > 0 ? [...pages, page.join('\n')] : pages;
}

// A web address can be wider than the box, and a word is never broken over two lines.
function withNarrowWords(paragraph: string, room: TextRoom): string {
  const oneLine: TextRoom = { ...room, maxLines: 1 };
  return paragraph
    .split(' ')
    .map((word) => clippedToRoom(word, oneLine))
    .join(' ');
}

// A paragraph taller than the room, cut into pieces that fit: after a sentence when one ends in
// the piece, otherwise after a line.
function piecesOfParagraph(paragraph: string, room: TextRoom): string[] {
  const pieces: string[] = [];
  let rest = paragraph;
  while (!fits(rest, room)) {
    const lines = breakLines(rest, room.measure);
    if (lines === null) {
      // Signs and words that must stay together are too wide; only cutting them helps.
      return [...pieces, clippedToRoom(rest, room)];
    }
    const fullPiece = lines.slice(0, room.maxLines).join(' ');
    const sentenceEnd = Math.max(...['. ', '! ', '? '].map((end) => fullPiece.lastIndexOf(end)));
    const endsWithSentence = /[.!?]$/.test(fullPiece);
    const piece = sentenceEnd > 0 && !endsWithSentence ? fullPiece.slice(0, sentenceEnd + 1) : fullPiece;
    pieces.push(piece);
    rest = rest.slice(piece.length).trimStart();
  }
  return rest === '' ? pieces : [...pieces, rest];
}
