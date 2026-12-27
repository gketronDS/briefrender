// Breaks a text into the lines that fit its box, from committed font measurements. The lines
// are drawn exactly as they are broken here. The estimate errs towards "too long": it keeps a
// small width reserve, so a drawn line never reaches past its box.
import { readFileSync } from 'node:fs';
import { z } from 'zod';

export type FontStyle = 'regular' | 'bold';

export interface FontFace {
  family: string;
  style: FontStyle;
  // The font file that was measured, in packages/render/fonts.
  fileName: string;
  fileSha256: string;
  // Height to allow for one line of text, in em (1 em = the font size).
  lineHeightEm: number;
  // Advance width in em, by code point. A character not in the map cannot be used.
  advances: ReadonlyMap<number, number>;
}

export interface TextBoxMeasure {
  face: FontFace;
  sizePt: number;
  widthPt: number;
}

export const CODE_FONT_FAMILY = 'Liberation Mono';

// Fonts drawn to the widths of a well-known one, so either name gives the same lines.
const SAME_WIDTHS_AS = new Map([
  ['Arial', 'Liberation Sans'],
  ['Calibri', 'Carlito'],
]);

// Lines are at least this far apart, whatever the font: closer lines are hard to read, and the
// letters of some fonts would touch. A font that declares more height gets what it declares.
const SMALLEST_LINE_HEIGHT_EM = 1.2;

// Kerning and rounding can make a drawn line slightly wider than the sum of its advances.
const WIDTH_RESERVE = 1.03;

const MetricsFileSchema = z.object({
  format: z.literal('briefrender-deck-font-metrics/1'),
  faces: z.array(
    z.object({
      family: z.string(),
      style: z.enum(['regular', 'bold']),
      font_file: z.string(),
      font_sha256: z.string(),
      units_per_em: z.number().positive(),
      line_height: z.number().positive(),
      // Runs of neighbouring characters: [first code point, [advance, advance, ...]].
      advances: z.array(z.tuple([z.number().int(), z.array(z.number().min(0))])),
    }),
  ),
});

const FACES = loadFaces();

function loadFaces(): FontFace[] {
  const metricsUrl = new URL('../../fonts/deck-font-metrics.json', import.meta.url);
  const file = MetricsFileSchema.parse(JSON.parse(readFileSync(metricsUrl, 'utf8')));
  return file.faces.map((face) => {
    const advances = new Map<number, number>();
    for (const [firstCodePoint, widths] of face.advances) {
      for (const [index, width] of widths.entries()) {
        advances.set(firstCodePoint + index, width / face.units_per_em);
      }
    }
    const lineHeightEm = Math.max(face.line_height / face.units_per_em, SMALLEST_LINE_HEIGHT_EM);
    return { family: face.family, style: face.style, fileName: face.font_file, fileSha256: face.font_sha256, lineHeightEm, advances };
  });
}

export function measuredFaces(): readonly FontFace[] {
  return FACES;
}

// The families a brand may name: measured ones that have a bold face, and their twins.
export function supportedFamilies(): string[] {
  const measured = FACES.filter((face) => face.style === 'bold').map((face) => face.family);
  return [...measured, ...SAME_WIDTHS_AS.keys()].sort();
}

export function isSupportedFamily(family: string): boolean {
  return supportedFamilies().includes(family);
}

export function findFace(family: string, style: FontStyle): FontFace {
  const measuredFamily = SAME_WIDTHS_AS.get(family) ?? family;
  const found = FACES.find((face) => face.family === measuredFamily && face.style === style);
  if (found === undefined) {
    throw new Error(`no measurements for ${family} ${style}`); // the brand check refuses such a family first
  }
  return found;
}

// The characters of `text` that the font has no measurements for, each once. Line breaks count
// as drawable: they only occur in code, where they separate paragraphs.
export function undrawableCharacters(text: string, face: FontFace): string[] {
  const missing = new Set<string>();
  for (const character of text) {
    if (character !== '\n' && !face.advances.has(character.codePointAt(0) as number)) {
      missing.add(character);
    }
  }
  return [...missing];
}

function textWidthPt(text: string, box: TextBoxMeasure): number {
  let widthEm = 0;
  for (const character of text) {
    widthEm += box.face.advances.get(character.codePointAt(0) as number) ?? 1;
  }
  return widthEm * box.sizePt * WIDTH_RESERVE;
}

// The text's lines, broken at spaces to fit the box's width, or null when some piece that
// cannot be broken is wider than the box. Each line break in the text starts a new line.
export function breakLines(text: string, box: TextBoxMeasure): string[] | null {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    const paragraphLines = breakParagraph(paragraph, box);
    if (paragraphLines === null) {
      return null;
    }
    lines.push(...paragraphLines);
  }
  return lines;
}

export function countLines(text: string, box: TextBoxMeasure): number | null {
  return breakLines(text, box)?.length ?? null;
}

function breakParagraph(paragraph: string, box: TextBoxMeasure): string[] | null {
  const [firstPiece = '', ...otherPieces] = unbreakablePieces(paragraph);
  if (textWidthPt(firstPiece, box) > box.widthPt) {
    return null;
  }
  const lines: string[] = [];
  let line = firstPiece;
  for (const piece of otherPieces) {
    if (textWidthPt(piece, box) > box.widthPt) {
      return null;
    }
    const longerLine = `${line} ${piece}`;
    if (textWidthPt(longerLine, box) <= box.widthPt) {
      line = longerLine;
    } else {
      lines.push(line);
      line = piece;
    }
  }
  return [...lines, line];
}

// Code keeps its own lines and its spaces: a line that is too wide is never broken (null).
export function codeLines(text: string, box: TextBoxMeasure): string[] | null {
  const lines = text.split('\n');
  return lines.some((line) => textWidthPt(line, box) > box.widthPt) ? null : lines;
}

// A line must not start with "!" or "/", nor end with "(": Unicode's line-breaking rules forbid
// a break at the spaces there. Only the plain case counts as a break here: a space after which a letter,
// a digit or an opening sign starts a new word.
const MAY_START_A_LINE = /^[\p{L}\p{N}#$@&+\-*<=>("']/u;
const MUST_NOT_END_A_LINE = /[([{\u2018\u201a\u201c\u201e\u00ab\u2039\u201d\u2019\u00bb"']$/;

function unbreakablePieces(paragraph: string): string[] {
  const pieces: string[] = [];
  for (const word of paragraph.split(' ')) {
    const previous = pieces.at(-1);
    const breaksHere = previous === undefined || (MAY_START_A_LINE.test(word) && !MUST_NOT_END_A_LINE.test(previous));
    if (breaksHere) {
      pieces.push(word);
    } else {
      pieces[pieces.length - 1] = `${previous} ${word}`;
    }
  }
  return pieces;
}
