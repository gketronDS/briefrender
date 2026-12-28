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
import { cutTablesGap, leftOutGap } from './blocks.ts';
import type { Block, ReadBlocks } from './blocks.ts';
import { RunningText } from './running-text.ts';
import { TableGrid } from './table-grid.ts';

// Word writes the first; a file saved as "Strict Open XML" has the second.
const WORD_NAMESPACES: ReadonlySet<string> = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
const DEFAULT_BODY_PART = 'word/document.xml';
const HEADER_OR_FOOTER = /^word\/(?:header|footer)\d*\.xml$/;
const COMMENTS_PART = 'word/comments.xml';
const PACKAGE_RELATIONSHIPS = '_rels/.rels';
// Read besides the body. Everything else in the file, such as its pictures, is never unpacked.
const WANTED_PART = /^(?:docProps\/core\.xml|word\/(?:styles|comments|header\d*|footer\d*)\.xml)$/;
// All wanted parts together. Reading XML takes about 70 times its size in memory; a book of a
// thousand pages has about this much.
const MAX_XML_BYTES = 12_000_000;
// Containers whose text is not part of the page's running text.
const LEFT_OUT: ReadonlySet<string> = new Set(['del', 'moveFrom', 'Fallback', 'txbxContent', 'pPr', 'rPr', 'sdtPr', 'tblPr', 'trPr', 'tcPr']);
const MAX_STYLE_STEPS = 20;
// Node.nodeType values.
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;

interface ParagraphStyle {
  // The outline level it gives: 1 for 'heading 1'; null for body text.
  headingLevel: number | null;
  isTitle: boolean;
  isList: boolean;
  isContentsList: boolean;
  isHidden: boolean;
}

type Styles = Map<string, ParagraphStyle>;

interface LeftOutCounts {
  pictures: number;
  textBoxes: number;
  footnotes: number;
  formulas: number;
  symbols: number;
  cutTables: number;
}

export async function readDocx(bytes: Uint8Array): Promise<ReadBlocks> {
  const relationships = await openPptxPackage(bytes, { isWanted: (name) => name === PACKAGE_RELATIONSHIPS, maxBytes: MAX_XML_BYTES });
  const bodyPart = bodyPartName(relationships);
  const pkg = await openPptxPackage(bytes, { isWanted: (name) => name === bodyPart || WANTED_PART.test(name), maxBytes: MAX_XML_BYTES });
  if (!pkg.parts.has(bodyPart)) {
    throw new DeckReadError('missing_part', `Missing part ${bodyPart}`);
  }
  const root = parseXmlPart(pkg, bodyPart).documentElement as Element;
  const styles = documentStyles(pkg, bodyPart);
  const counts: LeftOutCounts = { pictures: 0, textBoxes: 0, footnotes: 0, formulas: 0, symbols: 0, cutTables: 0 };
  const blocks: Block[] = [];
  let title: string | null = null;

  for (const element of topLevelContent(root)) {
    if (element.localName === 'tbl') {
      blocks.push(...tableBlocks(element, styles, counts));
      continue;
    }
    const text = paragraphText(element, styles, counts);
    if (text === '') {
      continue;
    }
    const style = styleOf(element, styles);
    if (style.isContentsList) {
      continue;
    }
    if (style.isTitle && title === null) {
      title = text;
    } else if (style.isTitle) {
      // The second line of a long title, or a new part of the document.
      blocks.push({ kind: 'heading', level: 1, text });
    } else if (style.headingLevel !== null) {
      blocks.push({ kind: 'heading', level: style.headingLevel, text });
    } else {
      blocks.push(style.isList ? { kind: 'list', text: `• ${text}` } : { kind: 'text', text });
    }
  }
  return { title: title ?? storedTitle(pkg) ?? firstHeading(blocks), blocks, gaps: [...gapsOf(counts), ...aroundThePageGap(pkg)] };
}

function gapsOf(counts: LeftOutCounts): MaterialGap[] {
  return [
    ...leftOutGap(counts.pictures, 'picture or chart', 'pictures or charts', 'pictures_left_out'),
    ...leftOutGap(counts.textBoxes, 'text box', 'text boxes', 'text_boxes_left_out'),
    ...leftOutGap(counts.footnotes, 'footnote', 'footnotes', 'footnotes_left_out'),
    ...leftOutGap(counts.formulas, 'formula', 'formulas', 'formulas_left_out'),
    ...leftOutGap(counts.symbols, 'symbol', 'symbols', 'symbols_left_out', 'only their own font can draw them'),
    ...cutTablesGap(counts.cutTables),
  ];
}

// Headers, footers and comments are rarely part of what a document says, but the user is told.
function aroundThePageGap(pkg: PptxPackage): MaterialGap[] {
  const hasText = (name: string, bytes: Uint8Array): boolean =>
    (HEADER_OR_FOOTER.test(name) || name === COMMENTS_PART) && /:t[ >]/.test(Buffer.from(bytes).toString('latin1'));
  if (![...pkg.parts].some(([name, bytes]) => hasText(name, bytes))) {
    return [];
  }
  return [{ place: 'the whole document', code: 'margins_left_out', reason: 'the text of headers, footers and comments was left out' }];
}

function bodyPartName(pkg: PptxPackage): string {
  if (!pkg.parts.has(PACKAGE_RELATIONSHIPS)) {
    return DEFAULT_BODY_PART;
  }
  const relationships = allDescendantElements(parseXmlPart(pkg, PACKAGE_RELATIONSHIPS).documentElement as Element);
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

function child(element: Element | undefined, name: string): Element | undefined {
  return element === undefined ? undefined : allChildElements(element).find((candidate) => isWord(candidate, name));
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

// <w:vanish/> and <w:vanish w:val="1"/> say yes; undefined when the element is not there.
function switchOf(element: Element | undefined): boolean | undefined {
  return element === undefined ? undefined : !['0', 'false', 'off'].includes(wordAttribute(element, 'val') ?? '');
}

// ── Text ────────────────────────────────────────────────────────────────────

function paragraphText(paragraph: Element, styles: Styles, counts: LeftOutCounts): string {
  const words = new RunningText();
  const isHiddenByStyle = styleOf(paragraph, styles).isHidden;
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
    if (isWord(element, 'r')) {
      return addRun(element, words, isHiddenByStyle, styles, counts);
    }
    return 'enter';
  });
  return words.take().trim();
}

// Without the text of elements inside it: Word writes none there, and a hostile file that nests
// thousands would otherwise give the same words again and again.
function ownText(element: Element): string {
  let text = '';
  for (let node = element.firstChild; node !== null; node = node.nextSibling) {
    text += node.nodeType === TEXT_NODE || node.nodeType === CDATA_SECTION_NODE ? (node.nodeValue ?? '') : '';
  }
  return text;
}

// The words of a run, which is a piece of a paragraph that looks the same throughout.
function addRun(run: Element, words: RunningText, isHiddenByStyle: boolean, styles: Styles, counts: LeftOutCounts): 'enter' | 'pass' {
  const properties = child(run, 'rPr');
  const runStyle = styles.get(wordAttribute(child(properties, 'rStyle'), 'val') ?? '');
  if (switchOf(child(properties, 'vanish')) ?? (isHiddenByStyle || runStyle?.isHidden === true)) {
    return 'pass';
  }
  const position = wordAttribute(child(properties, 'vertAlign'), 'val');
  for (const element of allChildElements(run)) {
    if (isWord(element, 't')) {
      const text = ownText(element);
      if (position === 'superscript' || position === 'subscript') {
        words.addShifted(position === 'superscript' ? 'raised' : 'lowered', text);
      } else {
        words.add(text);
      }
    } else if (isWord(element, 'tab')) {
      words.add(' ');
    } else if (isWord(element, 'br') || isWord(element, 'cr')) {
      words.add('\n');
    } else if (isWord(element, 'noBreakHyphen')) {
      words.add('-');
    } else if (isWord(element, 'sym')) {
      counts.symbols += 1;
      words.add(' ');
    } else if (isWord(element, 'footnoteReference') || isWord(element, 'endnoteReference')) {
      counts.footnotes += 1;
    }
  }
  // Pictures and text boxes stand deeper inside the run.
  return 'enter';
}

function tableBlocks(table: Element, styles: Styles, counts: LeftOutCounts): Block[] {
  const grid = new TableGrid();
  // What stands in each column of the row above, for cells that go on downwards.
  let above: string[] = [];
  walk(table, (element) => {
    if (!isWord(element, 'tr')) {
      return LEFT_OUT.has(element.localName ?? '') ? 'pass' : 'enter';
    }
    const rowProperties = child(element, 'trPr');
    if (child(rowProperties, 'del') !== undefined) {
      return 'pass';
    }
    grid.startRow();
    const texts: string[] = [];
    const addCell = (text: string, columnSpan: number): void => {
      grid.addCell(text, columnSpan);
      texts.push(text, ...Array<string>(columnSpan - 1).fill(''));
    };
    // A row can begin further to the right than the others.
    const skippedColumns = countIn(child(rowProperties, 'gridBefore'), 0);
    if (skippedColumns > 0) {
      addCell('', skippedColumns);
    }
    walk(element, (inner) => {
      if (!isWord(inner, 'tc')) {
        return LEFT_OUT.has(inner.localName ?? '') ? 'pass' : 'enter';
      }
      const properties = child(inner, 'tcPr');
      const merge = child(properties, 'vMerge');
      const goesOn = merge !== undefined && wordAttribute(merge, 'val') !== 'restart';
      const text = goesOn ? (above[texts.length] ?? '') : cellText(inner, styles, counts);
      addCell(text, Math.max(countIn(child(properties, 'gridSpan'), 1), 1));
      return 'pass';
    });
    above = texts;
    return 'pass';
  });
  const rows = grid.finished();
  counts.cutTables += grid.isCut ? 1 : 0;
  const isRealTable = rows.length >= 2 && (rows[0]?.length ?? 0) >= 2;
  if (isRealTable) {
    return [{ kind: 'table', rows }];
  }
  return rows.flat().filter((cell) => cell !== '').map((text) => ({ kind: 'text', text }));
}

// Every paragraph in the cell, also those of a table inside it.
function cellText(cell: Element, styles: Styles, counts: LeftOutCounts): string {
  const texts: string[] = [];
  walk(cell, (element) => {
    if (isWord(element, 'p')) {
      texts.push(paragraphText(element, styles, counts));
      return 'pass';
    }
    return LEFT_OUT.has(element.localName ?? '') ? 'pass' : 'enter';
  });
  return texts.filter((text) => text !== '').join(' ');
}

// How many columns an element such as <w:gridSpan w:val="2"/> names.
function countIn(element: Element | undefined, otherwise: number): number {
  const count = Number.parseInt(wordAttribute(element, 'val') ?? '', 10);
  return Number.isFinite(count) ? Math.min(Math.max(count, 0), 100) : otherwise;
}

// ── Styles ──────────────────────────────────────────────────────────────────

const PLAIN: ParagraphStyle = { headingLevel: null, isTitle: false, isList: false, isContentsList: false, isHidden: false };

// What one style says itself. `undefined` stands for nothing, and then the style it is based on
// decides.
interface OwnStyle {
  basedOn: string;
  headingLevel: number | null | undefined;
  isTitle: boolean;
  isList: boolean | undefined;
  isContentsList: boolean;
  isHidden: boolean | undefined;
}

function documentStyles(pkg: PptxPackage, bodyPart: string): Styles {
  const partName = posix.join(posix.dirname(bodyPart), 'styles.xml');
  if (!pkg.parts.has(partName)) {
    return new Map();
  }
  const elements = allChildElements(parseXmlPart(pkg, partName).documentElement as Element).filter((element) => isWord(element, 'style'));
  // Each style is looked at once, so that thousands based on one huge style cost no more.
  const own = new Map(elements.map((element) => [wordAttribute(element, 'styleId') ?? '', ownStyle(element)]));
  return new Map([...own].map(([id, style]) => [id, resolvedStyle(style, own)]));
}

function ownStyle(element: Element): OwnStyle {
  // Word stores the English names of its own styles, whatever language it shows.
  const name = (wordAttribute(child(element, 'name'), 'val') ?? '').toLowerCase();
  const properties = child(element, 'pPr');
  const namedLevel = /^heading ([1-9])$/.exec(name)?.[1];
  return {
    basedOn: wordAttribute(child(element, 'basedOn'), 'val') ?? '',
    headingLevel: namedLevel === undefined ? outlineLevel(properties) : Number(namedLevel),
    isTitle: name === 'title',
    isList: listMark(properties) ?? (name.startsWith('list ') ? true : undefined),
    isContentsList: /^toc \d$/.test(name),
    isHidden: switchOf(child(child(element, 'rPr'), 'vanish')),
  };
}

// A style takes over what the style it is based on says, unless it says otherwise itself.
function resolvedStyle(start: OwnStyle, own: Map<string, OwnStyle>): ParagraphStyle {
  let headingLevel: number | null | undefined;
  let isList: boolean | undefined;
  let isHidden: boolean | undefined;
  let isTitle = false;
  let isContentsList = false;
  let style: OwnStyle | undefined = start;
  for (let step = 0; style !== undefined && step < MAX_STYLE_STEPS; step += 1) {
    // A heading based on "Title" is a heading, and body text based on a heading is body text.
    const saysWhatItIs = headingLevel !== undefined || isTitle || isContentsList;
    if (!saysWhatItIs) {
      ({ headingLevel, isTitle, isContentsList } = style);
    }
    isList ??= style.isList;
    isHidden ??= style.isHidden;
    style = own.get(style.basedOn);
  }
  return { headingLevel: headingLevel ?? null, isTitle, isList: isList ?? false, isContentsList, isHidden: isHidden ?? false };
}

function styleOf(paragraph: Element, styles: Styles): ParagraphStyle {
  const properties = child(paragraph, 'pPr');
  const style = styles.get(wordAttribute(child(properties, 'pStyle'), 'val') ?? '') ?? PLAIN;
  const ownLevel = outlineLevel(properties);
  return {
    ...style,
    headingLevel: ownLevel === undefined ? style.headingLevel : ownLevel,
    isList: listMark(properties) ?? style.isList,
  };
}

// 0 to 8 stand for levels 1 to 9, and 9 for body text: null here.
function outlineLevel(properties: Element | undefined): number | null | undefined {
  const value = wordAttribute(child(properties, 'outlineLvl'), 'val') ?? '';
  if (!/^[0-9]$/.test(value)) {
    return undefined;
  }
  return value === '9' ? null : Number(value) + 1;
}

// Whether there is a number or bullet; undefined when nothing is said. Number 0 takes it away.
function listMark(properties: Element | undefined): boolean | undefined {
  const numbering = child(properties, 'numPr');
  return numbering === undefined ? undefined : wordAttribute(child(numbering, 'numId'), 'val') !== '0';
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
