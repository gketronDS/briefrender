// XML parsing for package parts. xmldom never fetches anything and never
// expands entities declared in a document; on top of that any document type
// node is refused here, as defence in depth beyond the 2048-byte header scan
// in zip.ts (a DOCTYPE can sit after a long comment).
import { DOMParser } from '@xmldom/xmldom';
import type { Document, Element } from '@xmldom/xmldom';
import { DeckReadError } from '../errors.ts';
import type { PptxPackage } from './zip.ts';

export const NS = {
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  c: 'http://schemas.openxmlformats.org/drawingml/2006/chart',
  mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  rels: 'http://schemas.openxmlformats.org/package/2006/relationships',
} as const;

// Node.nodeType values (there is no DOM lib, so they are spelled out).
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;
const DOCUMENT_TYPE_NODE = 10;

// The largest XML part this reader will parse, in bytes. xmldom needs about
// 65 to 70 MB of memory for each MB of XML, so one 62 MB slide part (in a
// 1.7 MB deck) ran the process out of memory with a raw crash. 16 MB of XML
// costs about 1.1 GB here, which still fits; anything larger is refused with
// a plain too_large error before the parser sees it. Real slides, layouts
// and charts are far smaller (kilobytes to a few hundred kilobytes).
export const MAX_XML_PART_BYTES = 16 * 1024 * 1024;

export function parseXmlBytes(bytes: Uint8Array, partName: string): Document {
  // The size check comes first, before decoding or parsing touches the bytes.
  if (bytes.length > MAX_XML_PART_BYTES) {
    throw new DeckReadError('too_large', `${partName} holds more than 16 MB of XML`);
  }

  const text = decodeUtf8(bytes, partName);

  // xmldom reports problems through onError with a level. Warnings (an
  // unusual but harmless construct) are ignored. Errors and fatal errors (for
  // example a mismatched tag, or a reference to an undeclared entity) stop
  // parsing: throwing from onError makes xmldom abandon the document with a
  // ParseError. The message stays plain (it names the part); xmldom's own
  // wording is kept on `cause`.
  const parser = new DOMParser({
    onError: (level, message) => {
      if (level !== 'warning') {
        throw new Error(message);
      }
    },
  });

  let document: Document;
  try {
    document = parser.parseFromString(text, 'application/xml');
  } catch (error) {
    throw new DeckReadError('invalid_xml', `Invalid XML in ${partName}`, { cause: error });
  }

  if (hasDocumentTypeNode(document)) {
    throw new DeckReadError('invalid_xml', `Invalid XML in ${partName}: a document type declaration is not allowed`);
  }
  if (document.documentElement === null) {
    throw new DeckReadError('invalid_xml', `Invalid XML in ${partName}: no root element`);
  }
  return document;
}

export function parseXmlPart(pkg: PptxPackage, partName: string): Document {
  const bytes = pkg.parts.get(partName);
  if (bytes === undefined) {
    throw new DeckReadError('missing_part', `Missing part ${partName}`);
  }
  return parseXmlBytes(bytes, partName);
}

// Direct children only (not descendants) with this namespace and local name,
// in document order.
export function childElements(parent: Element, ns: string, localName: string): Element[] {
  const matches: Element[] = [];
  for (let node = parent.firstChild; node !== null; node = node.nextSibling) {
    if (node.nodeType !== ELEMENT_NODE) {
      continue;
    }
    const element = node as Element;
    if (element.namespaceURI === ns && element.localName === localName) {
      matches.push(element);
    }
  }
  return matches;
}

export function firstChildElement(parent: Element, ns: string, localName: string): Element | null {
  return childElements(parent, ns, localName)[0] ?? null;
}

// Every direct child element, whatever its name, in document order.
export function allChildElements(parent: Element): Element[] {
  const children: Element[] = [];
  for (let node = parent.firstChild; node !== null; node = node.nextSibling) {
    if (node.nodeType === ELEMENT_NODE) {
      children.push(node as Element);
    }
  }
  return children;
}

// Descendants (children, grandchildren and so on, not `parent` itself) with
// this namespace and local name, in document order: XPath's `.//ns:name`.
// A deck is untrusted input, so this is one iterative pre-order walk with its
// own stack: neither a very wide element (hundreds of thousands of children)
// nor a very deeply nested one can overflow the call stack.
export function descendantElements(parent: Element, ns: string, localName: string): Element[] {
  return allDescendantElements(parent).filter(
    (element) => element.namespaceURI === ns && element.localName === localName,
  );
}

// Every descendant element, whatever its name, in document order.
export function allDescendantElements(parent: Element): Element[] {
  const descendants: Element[] = [];
  // Elements still to visit; the next one in document order is on top.
  const toVisit: Element[] = [];
  pushChildElementsInReverse(parent, toVisit);
  while (toVisit.length > 0) {
    const element = toVisit.pop() as Element;
    descendants.push(element);
    pushChildElementsInReverse(element, toVisit);
  }
  return descendants;
}

// Pushes the element children last to first, so they pop off first to last.
function pushChildElementsInReverse(parent: Element, stack: Element[]): void {
  for (let node = parent.lastChild; node !== null; node = node.previousSibling) {
    if (node.nodeType === ELEMENT_NODE) {
      stack.push(node as Element);
    }
  }
}

// An element's text as lxml's `element.text` gives it, which is what
// python-pptx reads: only the text before the first child node of any other
// kind (an element or a comment), and null when there is none at all.
// lxml merges CDATA into text, so CDATA sections count as text here.
export function lxmlText(element: Element): string | null {
  let text: string | null = null;
  for (let node = element.firstChild; node !== null; node = node.nextSibling) {
    if (node.nodeType !== TEXT_NODE && node.nodeType !== CDATA_SECTION_NODE) {
      break;
    }
    text = (text ?? '') + (node.nodeValue ?? '');
  }
  return text === '' ? null : text;
}

// The first run of text (text and CDATA nodes) directly inside an element,
// as the first result of XPath `text()`; null when the element holds no text.
// Unlike lxmlText, text after a comment still counts.
export function firstTextRun(element: Element): string | null {
  let run = '';
  for (let node = element.firstChild; node !== null; node = node.nextSibling) {
    const isText = node.nodeType === TEXT_NODE || node.nodeType === CDATA_SECTION_NODE;
    if (isText) {
      run += node.nodeValue ?? '';
    } else if (run !== '') {
      return run;
    }
  }
  return run === '' ? null : run;
}

// Package parts are UTF-8 in practice (python-pptx writes them so, and so do
// PowerPoint and Google Slides). Bytes that are not valid UTF-8 are refused
// rather than silently replaced. A leading byte-order mark is dropped.
function decodeUtf8(bytes: Uint8Array, partName: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new DeckReadError('invalid_xml', `Invalid XML in ${partName}: not valid UTF-8`);
  }
}

function hasDocumentTypeNode(document: Document): boolean {
  if (document.doctype !== null) {
    return true;
  }
  for (let node = document.firstChild; node !== null; node = node.nextSibling) {
    if (node.nodeType === DOCUMENT_TYPE_NODE) {
      return true;
    }
  }
  return false;
}
