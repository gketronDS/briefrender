// A Word document (.docx) -> blocks. The file is a zip of XML parts, like a .pptx, and is opened
// with the same limits. Only the text as it would be printed is kept: deleted and hidden text is
// left out, and so are comments.
import { posix } from 'node:path';
import type { Element } from '@xmldom/xmldom';
import type { MaterialGap } from '../../../../packages/contracts/src/source-material.ts';
import { DeckReadError } from '../errors.ts';
import { allChildElements, allDescendantElements, parseXmlPart } from '../pptx/xml.ts';
import { openPptxPackage } from '../pptx/zip.ts';
import type { PptxPackage } from '../pptx/zip.ts';
import { leftOutGap } from './blocks.ts';
import type { Block, ReadBlocks } from './blocks.ts';
import { TableGrid } from './table-grid.ts';

// Word writes the first; a file saved as "Strict Open XML" has the second.
const WORD_NAMESPACES: ReadonlySet<string> = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
const DEFAULT_BODY_PART = 'word/document.xml';
// Containers whose text is not part of the page's running text.
const LEFT_OUT: ReadonlySet<string> = new Set(['del', 'moveFrom', 'Fallback', 'txbxContent', 'pPr', 'rPr', 'sdtPr', 'tblPr', 'trPr', 'tcPr']);
const MAX_STYLE_STEPS = 20;

interface ParagraphStyle {
  // The outline level it gives: 1 for 'heading 1'; null for body text.
  headingLevel: number | null;
  isTitle: boolean;
  isList: boolean;
  isContentsList: boolean;
}

interface LeftOutCounts {
  pictures: number;
  textBoxes: number;
  footnotes: number;
  formulas: number;
}

export async function readDocx(bytes: Uint8Array): Promise<ReadBlocks> {
  const pkg = await openPptxPackage(bytes);
  const bodyPart = bodyPartName(pkg);
  if (!pkg.parts.has(bodyPart)) {
    throw new DeckReadError('missing_part', `Missing part ${bodyPart}`);
  }
  const root = parseXmlPart(pkg, bodyPart).documentElement as Element;
  const styles = paragraphStyles(pkg, bodyPart);
  const counts: LeftOutCounts = { pictures: 0, textBoxes: 0, footnotes: 0, formulas: 0 };
  const blocks: Block[] = [];
  let title: string | null = null;

  for (const element of topLevelContent(root)) {
    if (element.localName === 'tbl') {
      blocks.push(...tableBlocks(element, counts));
      continue;
    }
    const text = paragraphText(element, counts);
    if (text.trim() === '') {
      continue;
    }
    const style = styleOf(element, styles);
    if (style.isContentsList) {
      continue;
    }
    if (style.isTitle) {
      title ??= text;
    } else if (style.headingLevel !== null) {
      blocks.push({ kind: 'heading', level: style.headingLevel, text });
    } else {
      blocks.push(style.isList ? { kind: 'list', text: `• ${text}` } : { kind: 'text', text });
    }
  }
  return { title: title ?? storedTitle(pkg) ?? firstHeading(blocks), blocks, gaps: gapsOf(counts) };
}

function gapsOf(counts: LeftOutCounts): MaterialGap[] {
  return [
    ...leftOutGap(counts.pictures, 'picture or chart', 'pictures or charts', 'pictures_left_out'),
    ...leftOutGap(counts.textBoxes, 'text box', 'text boxes', 'text_boxes_left_out'),
    ...leftOutGap(counts.footnotes, 'footnote', 'footnotes', 'footnotes_left_out'),
    ...leftOutGap(counts.formulas, 'formula', 'formulas', 'formulas_left_out'),
  ];
}

function bodyPartName(pkg: PptxPackage): string {
  if (!pkg.parts.has('_rels/.rels')) {
    return DEFAULT_BODY_PART;
  }
  const relationships = allDescendantElements(parseXmlPart(pkg, '_rels/.rels').documentElement as Element);
  const target = relationships.find((element) => element.getAttribute('Type')?.endsWith('/officeDocument'))?.getAttribute('Target');
  return target ? posix.normalize(target.replace(/^\/+/, '')) : DEFAULT_BODY_PART;
}

// ── Walking the XML ─────────────────────────────────────────────────────────

function isWord(element: Element, name: string): boolean {
  return element.localName === name && WORD_NAMESPACES.has(element.namespaceURI ?? '');
}

// The elements inside `parent`, in document order. `look` says whether to go into each. It keeps a
// list of its own, so that a hostile file with deep nesting cannot overflow the call stack.
function walk(parent: Element, look: (element: Element) => 'enter' | 'pass'): void {
  const toVisit = allChildElements(parent).reverse();
  while (toVisit.length > 0) {
    const element = toVisit.pop() as Element;
    if (look(element) === 'enter') {
      for (const child of allChildElements(element).reverse()) {
        toVisit.push(child);
      }
    }
  }
}

// The paragraphs and tables of the page, also those inside containers such as a content control.
function topLevelContent(root: Element): Element[] {
  const content: Element[] = [];
  walk(root, (element) => {
    if (isWord(element, 'p') || isWord(element, 'tbl')) {
      content.push(element);
      return 'pass';
    }
    return LEFT_OUT.has(element.localName ?? '') ? 'pass' : 'enter';
  });
  return content;
}

function child(element: Element, name: string): Element | undefined {
  return allChildElements(element).find((candidate) => isWord(candidate, name));
}

// An attribute, whichever of the two namespaces it is written in.
function wordAttribute(element: Element | undefined, name: string): string | null {
  for (const namespace of WORD_NAMESPACES) {
    const value = element?.getAttributeNS(namespace, name);
    if (value !== null && value !== undefined && value !== '') {
      return value;
    }
  }
  return null;
}

// <w:vanish/> and <w:vanish w:val="1"/> say yes.
function isSwitchedOn(element: Element | undefined): boolean {
  return element !== undefined && !['0', 'false', 'off'].includes(wordAttribute(element, 'val') ?? '');
}

// ── Text ────────────────────────────────────────────────────────────────────

function paragraphText(paragraph: Element, counts: LeftOutCounts): string {
  let text = '';
  walk(paragraph, (element) => {
    const name = element.localName ?? '';
    if (name === 'txbxContent') {
      counts.textBoxes += 1;
      return 'pass';
    }
    if (name === 'oMath') {
      counts.formulas += 1;
      return 'pass';
    }
    if (LEFT_OUT.has(name)) {
      return 'pass';
    }
    if (name === 'pic' || name === 'chart' || name === 'imagedata') {
      counts.pictures += 1;
    }
    if (!WORD_NAMESPACES.has(element.namespaceURI ?? '')) {
      return 'enter';
    }
    if (name === 'r') {
      const properties = child(element, 'rPr');
      const isHidden = properties !== undefined && isSwitchedOn(child(properties, 'vanish'));
      return isHidden ? 'pass' : 'enter';
    }
    if (name === 't') {
      text += element.textContent ?? '';
    } else if (name === 'tab') {
      text += ' ';
    } else if (name === 'br' || name === 'cr') {
      text += '\n';
    } else if (name === 'noBreakHyphen') {
      text += '-';
    } else if (name === 'footnoteReference' || name === 'endnoteReference') {
      counts.footnotes += 1;
    }
    return 'enter';
  });
  return text.trim();
}

function tableBlocks(table: Element, counts: LeftOutCounts): Block[] {
  const grid = new TableGrid();
  // What stands in each column of the row above, for cells that go on downwards.
  let above: string[] = [];
  walk(table, (element) => {
    if (!isWord(element, 'tr')) {
      return LEFT_OUT.has(element.localName ?? '') ? 'pass' : 'enter';
    }
    if (child(element, 'trPr') !== undefined && child(child(element, 'trPr') as Element, 'del') !== undefined) {
      return 'pass';
    }
    grid.startRow();
    const texts: string[] = [];
    walk(element, (inner) => {
      if (!isWord(inner, 'tc')) {
        return LEFT_OUT.has(inner.localName ?? '') ? 'pass' : 'enter';
      }
      const properties = child(inner, 'tcPr');
      const merge = properties === undefined ? undefined : child(properties, 'vMerge');
      const goesOn = merge !== undefined && wordAttribute(merge, 'val') !== 'restart';
      const text = goesOn ? (above[texts.length] ?? '') : cellText(inner, counts);
      const span = Number.parseInt(wordAttribute(properties === undefined ? undefined : child(properties, 'gridSpan'), 'val') ?? '1', 10);
      const columnSpan = Number.isFinite(span) ? Math.min(Math.max(span, 1), 100) : 1;
      grid.addCell(text, columnSpan);
      texts.push(text, ...Array<string>(columnSpan - 1).fill(''));
      return 'pass';
    });
    above = texts;
    return 'pass';
  });
  const rows = grid.finished();
  const isRealTable = rows.length >= 2 && (rows[0]?.length ?? 0) >= 2;
  if (isRealTable) {
    return [{ kind: 'table', rows }];
  }
  return rows.flat().filter((cell) => cell !== '').map((text) => ({ kind: 'text', text }));
}

// Every paragraph in the cell, also those of a table inside it.
function cellText(cell: Element, counts: LeftOutCounts): string {
  const texts: string[] = [];
  walk(cell, (element) => {
    if (isWord(element, 'p')) {
      texts.push(paragraphText(element, counts));
      return 'pass';
    }
    return LEFT_OUT.has(element.localName ?? '') ? 'pass' : 'enter';
  });
  return texts.filter((text) => text !== '').join(' ');
}

// ── Styles ──────────────────────────────────────────────────────────────────

const PLAIN: ParagraphStyle = { headingLevel: null, isTitle: false, isList: false, isContentsList: false };

function paragraphStyles(pkg: PptxPackage, bodyPart: string): Map<string, ParagraphStyle> {
  const partName = posix.join(posix.dirname(bodyPart), 'styles.xml');
  if (!pkg.parts.has(partName)) {
    return new Map();
  }
  const elements = allChildElements(parseXmlPart(pkg, partName).documentElement as Element).filter((element) => isWord(element, 'style'));
  const byId = new Map(elements.map((element) => [wordAttribute(element, 'styleId') ?? '', element]));
  return new Map([...byId].map(([id, element]) => [id, resolvedStyle(element, byId)]));
}

// A style takes over what the style it is based on says, unless it says otherwise itself.
function resolvedStyle(start: Element, byId: Map<string, Element>): ParagraphStyle {
  let isList = false;
  let element: Element | undefined = start;
  for (let step = 0; element !== undefined && step < MAX_STYLE_STEPS; step += 1) {
    // Word stores the English names of its own styles, whatever language it shows.
    const name = (wordAttribute(child(element, 'name'), 'val') ?? '').toLowerCase();
    const properties = child(element, 'pPr');
    isList ||= name.startsWith('list ') || listMark(properties) === true;
    const headingLevel = /^heading ([1-9])$/.exec(name)?.[1];
    const level = headingLevel === undefined ? outlineLevel(properties) : Number(headingLevel);
    if (level !== null) {
      return { ...PLAIN, headingLevel: level };
    }
    if (name === 'title') {
      return { ...PLAIN, isTitle: true };
    }
    if (/^toc \d$/.test(name)) {
      return { ...PLAIN, isContentsList: true };
    }
    element = byId.get(wordAttribute(child(element, 'basedOn'), 'val') ?? '');
  }
  return { ...PLAIN, isList };
}

function styleOf(paragraph: Element, styles: Map<string, ParagraphStyle>): ParagraphStyle {
  const properties = child(paragraph, 'pPr');
  if (properties === undefined) {
    return PLAIN;
  }
  const style = styles.get(wordAttribute(child(properties, 'pStyle'), 'val') ?? '') ?? PLAIN;
  const ownLevel = outlineLevel(properties);
  return {
    ...style,
    headingLevel: ownLevel ?? style.headingLevel,
    isList: listMark(properties) ?? style.isList,
  };
}

// 0 to 8 stand for levels 1 to 9; 9 means body text.
function outlineLevel(properties: Element | undefined): number | null {
  const value = properties === undefined ? null : wordAttribute(child(properties, 'outlineLvl'), 'val');
  return value !== null && /^[0-8]$/.test(value) ? Number(value) + 1 : null;
}

// Whether the paragraph has a number or bullet; null when nothing is said. Number 0 takes it away.
function listMark(properties: Element | undefined): boolean | null {
  const numbering = properties === undefined ? undefined : child(properties, 'numPr');
  if (numbering === undefined) {
    return null;
  }
  return wordAttribute(child(numbering, 'numId'), 'val') !== '0';
}

// ── Title ───────────────────────────────────────────────────────────────────

function storedTitle(pkg: PptxPackage): string | null {
  const partName = 'docProps/core.xml';
  if (!pkg.parts.has(partName)) {
    return null;
  }
  const element = allChildElements(parseXmlPart(pkg, partName).documentElement as Element).find((candidate) => candidate.localName === 'title');
  const title = (element?.textContent ?? '').trim();
  return title === '' ? null : title;
}

function firstHeading(blocks: Block[]): string | null {
  const heading = blocks.find((block) => block.kind === 'heading');
  return heading?.kind === 'heading' ? heading.text : null;
}
