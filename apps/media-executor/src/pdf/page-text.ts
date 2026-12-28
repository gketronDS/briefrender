// The texts of a PDF's pages and where they stand, from the file that `pdftotext -bbox-layout`
// writes: per page its size, and blocks of lines of words, each with its corners in points.
import type { Element } from '@xmldom/xmldom';
import { DeckReadError } from '../errors.ts';
import { parseXmlBytes } from '../pptx/xml.ts';

// Corners as fractions of the page, from its top left.
export interface TextBlock {
  text: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// One list of blocks per page. `rotations` holds each page's turn in degrees, from pdfinfo.
export function readPageLayouts(layoutFile: string, rotations: number[]): TextBlock[][] {
  // Page by page, because the parser needs far more memory than the text it reads. The program
  // escapes every "<" of the document, so these marks can only be its own.
  const start = layoutFile.indexOf('<doc>');
  const end = layoutFile.lastIndexOf('</doc>');
  const pages = start === -1 || end === -1 ? [] : layoutFile.slice(start, end).split('<page ').slice(1);
  if (pages.length !== rotations.length) {
    throw new DeckReadError('invalid_pdf', `text was found for ${pages.length} pages of ${rotations.length}`);
  }
  return pages.map((page, index) => readPage(`<page ${page}`, index + 1, rotations[index] ?? 0));
}

// Characters that XML does not allow, which a document's fonts can still produce.
const NOT_ALLOWED_IN_XML = /[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu;

function readPage(xml: string, pageNumber: number, rotation: number): TextBlock[] {
  let page: Element | null;
  try {
    page = parseXmlBytes(new TextEncoder().encode(xml.replace(NOT_ALLOWED_IN_XML, '')), `page ${pageNumber}`).documentElement;
  } catch (error) {
    if (error instanceof DeckReadError && error.code !== 'too_large') {
      throw new DeckReadError('invalid_pdf', `the text of page ${pageNumber} cannot be read`, { cause: error });
    }
    throw error;
  }
  if (page === null) {
    return [];
  }
  // For a page lying on its side, the program gives the size before the turn but the places of
  // the words after it (seen with poppler 24.02).
  const isOnItsSide = Math.abs(rotation % 180) === 90;
  const width = numberOf(page, isOnItsSide ? 'height' : 'width');
  const height = numberOf(page, isOnItsSide ? 'width' : 'height');
  if (!(width > 0 && height > 0)) {
    throw new DeckReadError('invalid_pdf', `page ${pageNumber} has no size`);
  }
  return [...page.getElementsByTagName('block')].flatMap((block) => readBlock(block, width, height));
}

function readBlock(block: Element, width: number, height: number): TextBlock[] {
  const words: Omit<TextBlock, 'text'>[] = [];
  let text = '';
  for (const line of block.getElementsByTagName('line')) {
    const lineTexts: string[] = [];
    for (const word of line.getElementsByTagName('word')) {
      const place = {
        left: numberOf(word, 'xMin') / width,
        top: numberOf(word, 'yMin') / height,
        right: numberOf(word, 'xMax') / width,
        bottom: numberOf(word, 'yMax') / height,
      };
      const wordText = (word.textContent ?? '').trim();
      // A word cut off by the page's edge cannot be seen, so it must not be cited either.
      if (wordText !== '' && isOnPage(place)) {
        words.push(place);
        lineTexts.push(wordText);
      }
    }
    text = joinedLines(text, lineTexts.join(' '));
  }
  if (words.length === 0) {
    return [];
  }
  return [{ text, ...clampedToPage(words.reduce(boxAround)) }];
}

function numberOf(element: Element, name: string): number {
  return Number(element.getAttribute(name) ?? Number.NaN);
}

function isOnPage(place: Omit<TextBlock, 'text'>): boolean {
  const middleX = (place.left + place.right) / 2;
  const middleY = (place.top + place.bottom) / 2;
  return middleX >= 0 && middleX <= 1 && middleY >= 0 && middleY <= 1;
}

// A hyphen at the end of a line can belong to the word ("well-known") or only to the line break.
// The two look the same, so it stays; without the space the word is at least still one word.
function joinedLines(before: string, line: string): string {
  if (before === '' || line === '') {
    return before + line;
  }
  return /\p{L}-$/u.test(before) ? before + line : `${before} ${line}`;
}

type Box = Omit<TextBlock, 'text'>;

function boxAround(one: Box, other: Box): Box {
  return {
    left: Math.min(one.left, other.left),
    top: Math.min(one.top, other.top),
    right: Math.max(one.right, other.right),
    bottom: Math.max(one.bottom, other.bottom),
  };
}

function clampedToPage(box: Box): Box {
  const clamp = (value: number): number => Math.min(1, Math.max(0, value));
  return { left: clamp(box.left), top: clamp(box.top), right: clamp(box.right), bottom: clamp(box.bottom) };
}

// A scene shows about five elements at most, so more regions than that could not all be shown.
const MAX_REGIONS = 5;
// Joining compares every pair of neighbours each time, so a page in crumbs is first joined roughly.
const MAX_COMPARED_BLOCKS = 500;
// Where page numbers stand: the top and the bottom tenth. A line taller than this share of the
// page is a headline ('2024') and not a page number.
const MARGIN = 0.1;
const MAX_PAGE_NUMBER_HEIGHT = 0.025;
const PAGE_NUMBER = /^(?:page |p\. ?)?[-–—]? ?\d{1,4} ?[-–—]?(?: ?(?:\/|of) ?\d{1,4})?$/i;

// The parts of the page that a scene can point at, in reading order. Every text stays in one of
// them, except a page number.
export function pageRegions(blocks: TextBlock[]): TextBlock[] {
  const kept = blocks.filter((block) => !isPageNumber(block));
  const runLength = Math.ceil(kept.length / MAX_COMPARED_BLOCKS);
  const regions: TextBlock[] = [];
  for (let start = 0; start < kept.length; start += runLength) {
    regions.push(kept.slice(start, start + runLength).reduce(joinedBlocks));
  }
  while (regions.length > MAX_REGIONS) {
    const index = nearestNeighbours(regions);
    regions.splice(index, 2, joinedBlocks(regions[index] as TextBlock, regions[index + 1] as TextBlock));
  }
  return regions;
}

function isPageNumber(block: TextBlock): boolean {
  const isSmall = block.bottom - block.top <= MAX_PAGE_NUMBER_HEIGHT;
  return isSmall && (block.bottom <= MARGIN || block.top >= 1 - MARGIN) && PAGE_NUMBER.test(block.text);
}

function joinedBlocks(one: TextBlock, other: TextBlock): TextBlock {
  return { text: `${one.text}\n${other.text}`, ...boxAround(one, other) };
}

// The first of the two neighbours whose joint box covers the least that neither covered before.
function nearestNeighbours(regions: TextBlock[]): number {
  let best = 0;
  let bestGrowth = Number.POSITIVE_INFINITY;
  for (let index = 0; index + 1 < regions.length; index += 1) {
    const one = regions[index] as TextBlock;
    const other = regions[index + 1] as TextBlock;
    const growth = areaOf(boxAround(one, other)) - areaOf(one) - areaOf(other);
    if (growth < bestGrowth) {
      best = index;
      bestGrowth = growth;
    }
  }
  return best;
}

function areaOf(box: Box): number {
  return (box.right - box.left) * (box.bottom - box.top);
}
