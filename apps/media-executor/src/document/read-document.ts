// A document's bytes -> its source material (packages/contracts/src/source-material.ts): Word
// files, web pages, Markdown and plain text. PowerPoint decks, PDFs and notebooks have readers of
// their own. Nothing is fetched, no program is started, and nothing in the file is run.
import type { SourceMaterial } from '../../../../packages/contracts/src/source-material.ts';
import { DeckReadError } from '../errors.ts';
import { listZipEntryNames } from '../sniff.ts';
import { blocksToMaterial } from './blocks.ts';
import type { DocumentOrigin, ReadBlocks } from './blocks.ts';
import { decodeText, looksLikeText } from './decode-text.ts';
import { readDocx } from './read-docx.ts';
import { pageCharset, readHtml, siteCharset } from './read-html.ts';
import { readMarkdown } from './read-markdown.ts';
import { readPlainText } from './read-plain-text.ts';

export type DocumentFormat = 'docx' | 'html' | 'markdown' | 'text';

const FORMAT_OF_ENDING: ReadonlyMap<string, DocumentFormat> = new Map([
  ['.html', 'html'], ['.htm', 'html'], ['.xhtml', 'html'],
  ['.md', 'markdown'], ['.markdown', 'markdown'], ['.mdx', 'markdown'],
  ['.txt', 'text'], ['.text', 'text'],
]);
const FORMAT_OF_CONTENT_TYPE: ReadonlyMap<string, DocumentFormat> = new Map([
  ['text/html', 'html'], ['application/xhtml+xml', 'html'],
  ['text/markdown', 'markdown'], ['text/x-markdown', 'markdown'],
]);
const HTML_START = /^\s{0,1000}(?:<\?xml[^>]{0,200}>\s{0,1000})?(?:<!--[^>]{0,2000}-->\s{0,1000})?<(?:!doctype\s{1,20}html|html|head|body)\b/i;

// Text is a lot smaller than pictures; a file beyond this is a list of data and no document.
export const MAX_TEXT_BYTES = 10_000_000;

// `contentType` is what a site said, or '' for a dropped file. Null when it is no document.
export async function documentFormat(bytes: Uint8Array, filename: string, contentType = ''): Promise<DocumentFormat | null> {
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (isZip) {
    const names = await listZipEntryNames(bytes).catch(() => []);
    return names.some((name) => name.startsWith('word/')) ? 'docx' : null;
  }
  if (!looksLikeText(bytes)) {
    return null;
  }
  // The name of a file says more than a site that calls every raw file 'text/plain'. A page's
  // address often ends like a file, so for a page the site's word comes first.
  const mediaType = contentType.split(';')[0]?.trim() ?? '';
  const ending = /\.[a-z]+$/.exec(filename.toLowerCase())?.[0] ?? '';
  const byName = FORMAT_OF_CONTENT_TYPE.get(mediaType) ?? FORMAT_OF_ENDING.get(ending);
  if (byName !== undefined) {
    return byName;
  }
  const top = Buffer.from(bytes.subarray(0, 4_096)).toString('latin1');
  if (HTML_START.test(top)) {
    return 'html';
  }
  // A file without an ending, such as README; any other ending is not a document.
  return ending === '' && (mediaType === '' || mediaType === 'text/plain') ? 'text' : null;
}

export async function readDocument(bytes: Uint8Array, format: DocumentFormat, origin: DocumentOrigin, contentType = ''): Promise<SourceMaterial> {
  if (format === 'docx') {
    return blocksToMaterial(await readDocx(bytes), 'document', bytes, origin);
  }
  if (bytes.length > MAX_TEXT_BYTES) {
    throw new DeckReadError('too_large', `it holds more than ${MAX_TEXT_BYTES / 1_000_000} MB of text`);
  }
  const text = decodeText(bytes, format === 'html' ? pageCharset(bytes, contentType) : siteCharset(contentType));
  return blocksToMaterial(readText(text, format), format === 'html' ? 'web_page' : 'document', bytes, origin);
}

function readText(text: string, format: Exclude<DocumentFormat, 'docx'>): ReadBlocks {
  switch (format) {
    case 'html':
      return readHtml(text);
    case 'markdown':
      return readMarkdown(text);
    case 'text':
      return readPlainText(text);
  }
}
