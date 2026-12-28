// Recognises an uploaded file's format from its bytes and name, with the same
// tests in the same order as the reference's sniffers (dec:39-61, dec:97-102):
// pptx first, then pdf, then ipynb; the first match wins.
import yauzl from 'yauzl';

export type DeckFormat = 'pptx' | 'pdf' | 'ipynb';

// How much of a would-be notebook is searched for its marker keys (dec:58).
const NOTEBOOK_SCAN_BYTES = 65536;

export async function sniffDeckFormat(bytes: Uint8Array, filename: string): Promise<DeckFormat | null> {
  if (await looksLikePptx(bytes, filename)) {
    return 'pptx';
  }
  if (looksLikePdf(bytes)) {
    return 'pdf';
  }
  if (looksLikeNotebook(bytes, filename)) {
    return 'ipynb';
  }
  return null;
}

// A zip (local file header signature `PK\x03\x04`) that is either named
// `.pptx` or has at least one entry under `ppt/`.
async function looksLikePptx(bytes: Uint8Array, filename: string): Promise<boolean> {
  if (!startsWithAscii(bytes, 'PK\x03\x04')) {
    return false;
  }
  if (filename.toLowerCase().endsWith('.pptx')) {
    return true;
  }
  try {
    const entryNames = await listZipEntryNames(bytes);
    return entryNames.some((name) => name.startsWith('ppt/'));
  } catch {
    return false;
  }
}

function looksLikePdf(bytes: Uint8Array): boolean {
  return startsWithAscii(bytes, '%PDF-');
}

// A JSON object (after leading whitespace) that is either named `.ipynb` or
// mentions both `"nbformat"` and `"cells"` near the start.
function looksLikeNotebook(bytes: Uint8Array, filename: string): boolean {
  if (firstNonWhitespaceByte(withoutByteOrderMark(bytes)) !== OPENING_BRACE) {
    return false;
  }
  if (filename.toLowerCase().endsWith('.ipynb')) {
    return true;
  }
  const head = asLatin1(bytes.subarray(0, NOTEBOOK_SCAN_BYTES));
  return head.includes('"nbformat"') && head.includes('"cells"');
}

// Some Windows editors put these three bytes in front of a UTF-8 text.
function withoutByteOrderMark(bytes: Uint8Array): Uint8Array {
  return startsWithAscii(bytes, '\xef\xbb\xbf') ? bytes.subarray(3) : bytes;
}

// Only the central directory is read: names, no entry data. Names are taken
// verbatim (strictFileNames on, so a backslash is kept) and without yauzl's path
// checks, like Python's zipfile.namelist() on POSIX; the guarded
// reading happens later in openPptxPackage.
export async function listZipEntryNames(bytes: Uint8Array): Promise<string[]> {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const zipFile = await yauzl.fromBufferPromise(buffer, { lazyEntries: true, decodeStrings: false });
  const names: string[] = [];
  try {
    for await (const entry of zipFile.eachEntry()) {
      names.push(yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, entry.fileNameRaw, entry.extraFields, true));
    }
  } finally {
    zipFile.close();
  }
  return names;
}

// Python's bytes.lstrip() skips ASCII whitespace: space, \t, \n, \v, \f, \r.
const ASCII_WHITESPACE = new Set([0x20, 0x09, 0x0a, 0x0b, 0x0c, 0x0d]);
const OPENING_BRACE = 0x7b; // '{'

function firstNonWhitespaceByte(bytes: Uint8Array): number | undefined {
  return bytes.find((byte) => !ASCII_WHITESPACE.has(byte));
}

function startsWithAscii(bytes: Uint8Array, prefix: string): boolean {
  return asLatin1(bytes.subarray(0, prefix.length)) === prefix;
}

// One character per byte, so byte-level prefix and substring tests read plainly.
function asLatin1(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
}
