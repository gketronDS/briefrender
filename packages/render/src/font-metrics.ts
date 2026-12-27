// The pinned caption font and its measurements. Captions and the watermark are drawn with
// exactly one committed font file (no fallback font, D11); its character coverage and advance
// widths are committed beside it as data (fonts/inter-semibold.metrics.json, see fonts/README.md),
// so line breaking needs no font library.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { ManifestFont } from '../../contracts/src/render-manifest.ts';

export const CAPTION_FONT_PATH: string = fileURLToPath(new URL('../fonts/Inter-SemiBold.otf', import.meta.url));
export const CAPTION_METRICS_PATH: string = fileURLToPath(new URL('../fonts/inter-semibold.metrics.json', import.meta.url));

export interface FontMetrics {
  family: string;
  fileName: string;
  fontSha256: string;
  unitsPerEm: number;
  // Font units above (positive) and below (negative) the baseline.
  ascender: number;
  descender: number;
  // Advance width in font units, by Unicode code point. A code point not in the map is not
  // drawn by the font.
  advances: ReadonlyMap<number, number>;
}

const FontMetricsFileSchema = z.object({
  format: z.literal('briefrender-font-metrics/1'),
  font_file: z.string(),
  font_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  family: z.string(),
  units_per_em: z.number().int().positive(),
  ascender: z.number(),
  descender: z.number(),
  // [code point, advance width in font units] pairs.
  advances: z.array(z.tuple([z.number().int().min(0), z.number().min(0)])),
});

export function parseFontMetrics(raw: unknown): FontMetrics {
  const file = FontMetricsFileSchema.parse(raw);
  return {
    family: file.family,
    fileName: file.font_file,
    fontSha256: file.font_sha256,
    unitsPerEm: file.units_per_em,
    ascender: file.ascender,
    descender: file.descender,
    advances: new Map(file.advances),
  };
}

export async function loadCaptionFontMetrics(): Promise<FontMetrics> {
  const text = await readFile(CAPTION_METRICS_PATH, 'utf8');
  return parseFontMetrics(JSON.parse(text) as unknown);
}

// C0 controls, DEL and C1 controls. The font maps U+0000, so coverage alone would let a
// control character through; FFmpeg would draw it as a box or act on it.
function isControlCharacter(codePoint: number): boolean {
  const isC0 = codePoint <= 0x1f;
  const isDeleteOrC1 = codePoint >= 0x7f && codePoint <= 0x9f;
  return isC0 || isDeleteOrC1;
}

function isDrawable(codePoint: number, metrics: FontMetrics): boolean {
  return metrics.advances.has(codePoint) && !isControlCharacter(codePoint);
}

// The characters the font cannot draw, each once, in order of first appearance.
export function uncoveredCharacters(text: string, metrics: FontMetrics): string[] {
  const found: string[] = [];
  // A Set answers "seen already?" at once; searching the array instead made 100,000 distinct
  // characters take about 16 seconds (the time grew with the square of the count).
  const foundCodePoints = new Set<number>();
  // for...of walks code points, so an emoji (two UTF-16 units) is one character.
  for (const character of text) {
    const codePoint = character.codePointAt(0) as number;
    if (!isDrawable(codePoint, metrics) && !foundCodePoints.has(codePoint)) {
      foundCodePoints.add(codePoint);
      found.push(character);
    }
  }
  return found;
}

// A refusal names at most this many characters, so its sentence stays short however many
// characters the text has.
const MAX_DESCRIBED_CHARACTERS = 10;

// 'U+1F600 😀, U+4E2D 中'. A control character is named by its number alone (it has no picture).
// Past the first 10, the rest are counted: '… U+4E2D 中 and 3 more'.
export function describeCharacters(characters: string[]): string {
  const named = characters.slice(0, MAX_DESCRIBED_CHARACTERS);
  const described = named.map((character) => {
    const codePoint = character.codePointAt(0) as number;
    const name = `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
    return isControlCharacter(codePoint) ? name : `${name} ${character}`;
  });
  const list = described.join(', ');
  const notNamedCount = characters.length - named.length;
  return notNamedCount > 0 ? `${list} and ${notNamedCount} more` : list;
}

// Sums advances in font units (whole numbers) and divides once, so the result is exact.
function sumAdvances(text: string, metrics: FontMetrics, uncoveredAdvance: number | null): number {
  let totalUnits = 0;
  for (const character of text) {
    const codePoint = character.codePointAt(0) as number;
    const advance = metrics.advances.get(codePoint);
    if (advance !== undefined && !isControlCharacter(codePoint)) {
      totalUnits += advance;
    } else if (uncoveredAdvance !== null) {
      totalUnits += uncoveredAdvance;
    } else {
      throw new Error(`the caption font cannot draw ${describeCharacters([character])}`);
    }
  }
  return totalUnits / metrics.unitsPerEm;
}

// The width of a line in em: the sum of its characters' advances. Kerning is not included
// (FFmpeg kerns when drawing, so a drawn line is a little narrower; see fonts/README.md).
// Throws on a character the font cannot draw: such text must be refused before it is measured.
export function textWidthEm(text: string, metrics: FontMetrics): number {
  return sumAdvances(text, metrics, null);
}

// The width of text that is never drawn (captions kept only in the sidecar files): a character
// the font lacks counts as one em, the usual advance of a CJK character or an emoji.
export function undrawnTextWidthEm(text: string, metrics: FontMetrics): number {
  return sumAdvances(text, metrics, metrics.unitsPerEm);
}

// What the manifest records about the font, so an export can check it uses the same file.
export function manifestFontPin(metrics: FontMetrics): ManifestFont {
  return {
    family: metrics.family,
    file_name: metrics.fileName,
    sha256: metrics.fontSha256,
    units_per_em: metrics.unitsPerEm,
    ascender_em: metrics.ascender / metrics.unitsPerEm,
    descender_em: metrics.descender / metrics.unitsPerEm,
  };
}
