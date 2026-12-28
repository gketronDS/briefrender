// Cuts an HTML page into its tags and the text between them, in one pass from start to end. It
// builds no page and opens nothing that the page names.
import { withoutEntities } from './html-entities.ts';

export type HtmlPiece =
  | { kind: 'text'; text: string }
  // `closesItself` is for '<svg/>': only the tags of drawings and formulas can end that way.
  | { kind: 'open'; tag: string; attributes: Map<string, string>; closesItself: boolean }
  | { kind: 'close'; tag: string };

// Their content is not HTML: it goes on to the closing tag, whatever stands in between.
const RAW_CONTENT: ReadonlySet<string> = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'iframe', 'xmp', 'noembed', 'noframes']);
const MAX_ATTRIBUTES = 200;

export function* htmlPieces(html: string): Generator<HtmlPiece> {
  // Only A to Z are changed, so every place in it is the same place in `html`.
  const lowered = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  let position = 0;
  while (position < html.length) {
    const start = html.indexOf('<', position);
    if (start === -1) {
      yield { kind: 'text', text: withoutEntities(html.slice(position)) };
      return;
    }
    if (start > position) {
      yield { kind: 'text', text: withoutEntities(html.slice(position, start)) };
    }
    const next = lowered.charAt(start + 1);
    if (html.startsWith('<!--', start)) {
      position = endAfter(html, '-->', start + 4);
    } else if (next === '!' || next === '?') {
      position = endAfter(html, '>', start);
    } else if (next === '/' && /[a-z]/.test(lowered.charAt(start + 2))) {
      const tag = nameAt(lowered, start + 2);
      position = endAfter(html, '>', start + 2 + tag.length);
      yield { kind: 'close', tag };
    } else if (/[a-z]/.test(next)) {
      const tag = nameAt(lowered, start + 1);
      const { attributes, end } = readAttributes(html, start + 1 + tag.length);
      position = end;
      yield { kind: 'open', tag, attributes, closesItself: html.charAt(end - 2) === '/' };
      if (RAW_CONTENT.has(tag)) {
        const close = lowered.indexOf(`</${tag}`, position);
        const contentEnd = close === -1 ? html.length : close;
        yield { kind: 'text', text: tag === 'title' ? withoutEntities(html.slice(position, contentEnd)) : html.slice(position, contentEnd) };
        position = contentEnd;
      }
    } else {
      // A "<" that starts no tag, as in 'a < b'.
      yield { kind: 'text', text: '<' };
      position = start + 1;
    }
  }
}

function endAfter(html: string, mark: string, from: number): number {
  const found = html.indexOf(mark, from);
  return found === -1 ? html.length : found + mark.length;
}

function nameAt(lowered: string, from: number): string {
  let end = from;
  while (end < lowered.length && !/[\s/>]/.test(lowered.charAt(end))) {
    end += 1;
  }
  return lowered.slice(from, end);
}

// From behind the tag's name to behind its '>'. A '>' inside quotes does not end the tag.
function readAttributes(html: string, from: number): { attributes: Map<string, string>; end: number } {
  const attributes = new Map<string, string>();
  let position = from;
  while (position < html.length) {
    const character = html.charAt(position);
    if (character === '>') {
      return { attributes, end: position + 1 };
    }
    if (/[\s/]/.test(character)) {
      position += 1;
      continue;
    }
    const nameStart = position;
    // A name may start with '=', oddly, but never holds one later.
    position += 1;
    while (position < html.length && !/[\s/>=]/.test(html.charAt(position))) {
      position += 1;
    }
    const name = html.slice(nameStart, position).toLowerCase();
    while (/\s/.test(html.charAt(position))) {
      position += 1;
    }
    let value = '';
    if (html.charAt(position) === '=') {
      position += 1;
      while (/\s/.test(html.charAt(position))) {
        position += 1;
      }
      const quote = html.charAt(position);
      if (quote === '"' || quote === "'") {
        const closing = html.indexOf(quote, position + 1);
        const valueEnd = closing === -1 ? html.length : closing;
        value = html.slice(position + 1, valueEnd);
        position = valueEnd + 1;
      } else {
        const valueStart = position;
        while (position < html.length && !/[\s>]/.test(html.charAt(position))) {
          position += 1;
        }
        value = html.slice(valueStart, position);
      }
    }
    if (!attributes.has(name) && attributes.size < MAX_ATTRIBUTES) {
      attributes.set(name, withoutEntities(value));
    }
  }
  return { attributes, end: html.length };
}
