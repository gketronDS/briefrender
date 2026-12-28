// The look of a deck: colours, a font and an optional logo, read from a brand.json that a user
// hands in. The logo is the only file it can name, and only inside brand.json's own folder.
import { realpath } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { crc32 } from 'node:zlib';
import { z } from 'zod';
import { quoted } from '../../../../packages/contracts/src/printable-text.ts';
import { readPngSize } from '../slide-images.ts';
import { contrastRatio } from '../../../../packages/render/src/slide/colors.ts';
import type { DeckIssue, DeckIssueCode } from './deck-issues.ts';
import { fileErrorCode, readFileSafely } from './safe-file.ts';
import type { FileReading } from './safe-file.ts';
import { isSupportedFamily, supportedFamilies } from '../../../../packages/render/src/slide/text-fit.ts';

export interface BrandColors {
  background: string;
  text: string;
  accent: string;
  muted: string;
}

export interface Logo {
  png: Uint8Array;
  widthPx: number;
  heightPx: number;
}

export interface Brand {
  name: string;
  colors: BrandColors;
  fontFamily: string;
  logo: Logo | null;
}

// `inputPaths`: the files that were read (brand.json, and the logo if it names one), so that a
// command can make sure it never writes over them.
export type BrandLoading = { status: 'loaded'; brand: Brand; inputPaths: string[] } | { status: 'refused'; issues: DeckIssue[] };

const DEFAULT_FONT_FAMILY = 'Liberation Sans';
const MAX_BRAND_BYTES = 100_000;
const MAX_LOGO_BYTES = 1_000_000;
// A small file can unpack to an enormous picture; FFmpeg would have to hold it in memory.
const MAX_LOGO_SIDE_PX = 4000;

// WCAG 2 asks for a contrast of at least 3 for large text. The text, accent and muted colours
// all colour some text (points, kickers and labels), so each must meet it.
const MIN_CONTRAST = 3;

export const DEFAULT_BRAND: Brand = {
  name: 'Briefrender',
  colors: { background: '#FFFFFF', text: '#17202A', accent: '#1F5FBF', muted: '#5D6975' },
  fontFamily: DEFAULT_FONT_FAMILY,
  logo: null,
};

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a colour written as #RRGGBB');

const BrandFileSchema = z.strictObject({
  name: z.string().min(1).max(80).regex(/^[^\p{Cc}\p{Cs}\ufffe\uffff]*$/u, 'must not hold control characters'),
  colors: z.strictObject({ background: hexColor, text: hexColor, accent: hexColor, muted: hexColor }),
  font_family: z.string().max(80).default(DEFAULT_FONT_FAMILY),
  logo: z.string().min(1).max(300).optional(),
});

export async function loadBrand(brandPath: string): Promise<BrandLoading> {
  const reading = await readFileSafely(brandPath, { maxBytes: MAX_BRAND_BYTES });
  if (reading.status === 'failed') {
    const code = reading.reason === 'too_large' ? 'invalid_brand' : 'brand_unreadable';
    return refused(code, `The brand file ${readingProblem(reading, '100 kB')}.`);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(reading.bytes));
  } catch {
    return refused('invalid_brand', 'The brand file is not valid JSON text in UTF-8.');
  }
  const parsed = BrandFileSchema.safeParse(raw);
  if (!parsed.success) {
    return { status: 'refused', issues: parsed.error.issues.map(shapeIssue) };
  }

  const file = parsed.data;
  const contrastProblems = contrastIssues(file.colors);
  if (contrastProblems.length > 0) {
    return { status: 'refused', issues: contrastProblems };
  }
  if (!isSupportedFamily(file.font_family)) {
    const message = `The brand's font ${quoted(file.font_family)} is not one of the fonts this command can measure: ${supportedFamilies().join(', ')}.`;
    return refused('unsupported_font', message);
  }
  const brand: Brand = { name: file.name, colors: file.colors, fontFamily: file.font_family, logo: null };
  if (file.logo === undefined) {
    return { status: 'loaded', brand, inputPaths: [brandPath] };
  }
  const logo = await loadLogo(dirname(brandPath), file.logo);
  if ('code' in logo) {
    return { status: 'refused', issues: [logo] };
  }
  return { status: 'loaded', brand: { ...brand, logo }, inputPaths: [brandPath, join(dirname(brandPath), file.logo)] };
}

function refused(code: DeckIssueCode, message: string): BrandLoading {
  return { status: 'refused', issues: [{ code, message }] };
}

function shapeIssue(issue: z.core.$ZodIssue): DeckIssue {
  const place = issue.path.length === 0 ? 'its top level' : issue.path.join('.');
  const problem = issue.code === 'unrecognized_keys' ? `unknown field ${quoted(issue.keys[0] ?? '')}` : issue.message;
  return { code: 'invalid_brand', message: `The brand file is not valid at ${place}: ${problem}.` };
}

function contrastIssues(colors: BrandColors): DeckIssue[] {
  const issues: DeckIssue[] = [];
  for (const name of ['text', 'accent', 'muted'] as const) {
    const contrast = contrastRatio(colors[name], colors.background);
    if (contrast < MIN_CONTRAST) {
      // Cut, not rounded, so 2.98 is not printed as "3.0, and at least 3 is needed".
      const shownContrast = (Math.floor(contrast * 10) / 10).toFixed(1);
      const message =
        `The brand's ${name} colour ${colors[name]} cannot be read on its background ${colors.background}: ` +
        `the contrast is ${shownContrast}, and at least ${MIN_CONTRAST} is needed.`;
      issues.push({ code: 'low_contrast', message });
    }
  }
  return issues;
}

function readingProblem(reading: Extract<FileReading, { status: 'failed' }>, limit: string): string {
  if (reading.reason === 'too_large') return `is larger than ${limit}`;
  if (reading.reason === 'not_a_file') return 'is not an ordinary file';
  return `cannot be read (${reading.reason.errorCode})`;
}

// --- the logo ------------------------------------------------------------------------

async function loadLogo(brandFolder: string, logoPath: string): Promise<Logo | DeckIssue> {
  const shownPath = quoted(logoPath);
  if (!isRelativePathInside(logoPath)) {
    const message = `The logo ${shownPath} must be a relative path inside the brand file's folder, with no ".." and no backslash.`;
    return { code: 'unsafe_logo_path', message };
  }
  const fullPath = join(brandFolder, logoPath);
  const symlinkIssue: DeckIssue = { code: 'unsafe_logo_path', message: `The logo ${shownPath} is reached through a symbolic link; use the picture file itself.` };
  try {
    // The folder itself may be reached through a link (the user chose it); nothing below it may.
    const expectedRealPath = join(await realpath(brandFolder), logoPath);
    if ((await realpath(fullPath)) !== expectedRealPath) {
      return symlinkIssue;
    }
  } catch (error) {
    const errorCode = fileErrorCode(error);
    if (errorCode === null) throw error;
    return { code: 'logo_unreadable', message: `The logo ${shownPath} cannot be read (${errorCode}).` };
  }

  const reading = await readFileSafely(fullPath, { maxBytes: MAX_LOGO_BYTES, refuseSymlink: true });
  if (reading.status === 'failed') {
    return { code: 'logo_unreadable', message: `The logo ${shownPath} ${readingProblem(reading, '1 MB')}.` };
  }
  const size = readPngSize(reading.bytes);
  if (size === null || !isCompletePng(reading.bytes)) {
    return { code: 'logo_not_png', message: `The logo ${shownPath} is not a complete PNG picture.` };
  }
  const longestSide = Math.max(size.width, size.height);
  const shortestSide = Math.min(size.width, size.height);
  if (shortestSide < 1 || longestSide > MAX_LOGO_SIDE_PX) {
    return { code: 'logo_not_png', message: `The logo ${shownPath} must be at least 1 and at most ${MAX_LOGO_SIDE_PX} pixels on each side.` };
  }
  return { png: reading.bytes, widthPx: size.width, heightPx: size.height };
}

function isRelativePathInside(path: string): boolean {
  const isPlain = !path.includes('\\') && !path.includes('\0') && !/^[A-Za-z]:/.test(path);
  // Only an already normal path is taken: no "..", ".", "//" or trailing "/".
  const isNormal = posix.normalize(path) === path && !path.endsWith('/') && path !== '.';
  return isPlain && isNormal && !posix.isAbsolute(path) && !path.split('/').includes('..');
}

const PNG_SIGNATURE_BYTES = 8;
// Each chunk is a 4-byte length, a 4-byte type, the data and a 4-byte checksum.
const CHUNK_OVERHEAD_BYTES = 12;

// Walks the PNG's chunks: every checksum must match, there must be picture data, and the file
// must end right after its IEND chunk. The picture data itself is not unpacked.
export function isCompletePng(bytes: Uint8Array): boolean {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let hasPictureData = false;
  let offset = PNG_SIGNATURE_BYTES;
  while (offset + CHUNK_OVERHEAD_BYTES <= file.length) {
    const dataLength = file.readUInt32BE(offset);
    const checksumOffset = offset + 8 + dataLength;
    if (checksumOffset + 4 > file.length) {
      return false;
    }
    if (crc32(file.subarray(offset + 4, checksumOffset)) !== file.readUInt32BE(checksumOffset)) {
      return false;
    }
    const type = file.toString('latin1', offset + 4, offset + 8);
    offset = checksumOffset + 4;
    if (type === 'IDAT') hasPictureData = true;
    if (type === 'IEND') return hasPictureData && offset === file.length;
  }
  return false;
}
