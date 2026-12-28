// What `decompose` prints when it is done: what was read, where it was written, and everything
// that was left out.
import { skippedShapes } from '../../../packages/contracts/src/deck.ts';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { sourceGaps } from '../../../packages/contracts/src/source-gaps.ts';
import type { DecomposeResult } from '../../media-executor/src/decompose-pptx.ts';
import { MAX_SCENES } from '../../../packages/render/src/render-issues.ts';
import type { SlideImagesResult } from '../../media-executor/src/slide-images.ts';

// What one unit of the deck is called, and the name of its pictures (a notebook has none).
interface Words {
  unit: string;
  pictures: string | null;
}
const SLIDE_WORDS: Words = { unit: 'slide', pictures: 'Slide images' };
const WORDS_FOR_FORMAT = new Map<unknown, Words>([
  ['pdf', { unit: 'page', pictures: 'Page images' }],
  ['ipynb', { unit: 'part', pictures: null }],
]);

const MAX_LISTED_GAPS = 20;

export function decomposeReport(result: DecomposeResult, deckJsonPath: string): string {
  const { deck, slideImages } = result;
  const words = WORDS_FOR_FORMAT.get(deck.source.format) ?? SLIDE_WORDS;
  const lines = [
    `Deck ${deck.id}: ${counted(deck.units.length, words.unit)}, ${counted(Object.keys(deck.elements).length, 'element')}`,
    `Wrote ${deckJsonPath}`,
  ];
  if (words.pictures !== null) {
    lines.push(`${words.pictures}: ${describePictures(slideImages)}`);
  }
  const shapes = skippedShapes(deck);
  if (shapes.length > 0) {
    lines.push(`Skipped ${counted(shapes.length, 'shape')}:`, ...shapes.map((shape) => reasonLine(shape.reason)));
  }
  const gaps = sourceGaps(deck);
  if (gaps.length > 0) {
    lines.push(`Left out or unsure, ${counted(gaps.length, 'case')}:`, ...gaps.slice(0, MAX_LISTED_GAPS).map((gap) => reasonLine(gap.reason)));
  }
  if (gaps.length > MAX_LISTED_GAPS) {
    lines.push(`  … and ${gaps.length - MAX_LISTED_GAPS} more (all are in deck.json, under source.gaps)`);
  }
  if (deck.units.length > MAX_SCENES) {
    lines.push(`Take care: a video can have at most ${MAX_SCENES} scenes, and this has ${counted(deck.units.length, words.unit)}. Use a shorter file if render refuses it.`);
  }
  return `${lines.join('\n')}\n`;
}

function counted(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

// Characters that show as blank space: all of Unicode's spaces, and the braille and Hangul
// blanks, which are not counted as spaces.
const BLANK_RUN = /[\s\u2800\u115f\u1160\u3164\uffa0]+/g;

// A reason can quote the deck, for example a placeholder type. A deck could pad it with
// spaces up to the terminal's width, so that the rest wraps and looks like a line of the
// command's own; each run of spaces is therefore printed as one.
function reasonLine(reason: string): string {
  return `  ${printableSentence(reason).replace(BLANK_RUN, ' ')}`;
}

function describePictures(slideImages: SlideImagesResult): string {
  if (slideImages.status === 'rendered') {
    return `rendered ${slideImages.images.length} at ${slideImages.widthPx}x${slideImages.heightPx}`;
  }
  if (slideImages.status === 'skipped') {
    return 'skipped';
  }
  // The detail can quote a program's stderr, which may repeat text from the deck.
  return `unavailable (${slideImages.reason}): ${printableSentence(slideImages.detail)}`;
}
