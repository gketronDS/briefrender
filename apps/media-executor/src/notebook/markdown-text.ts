// The words of a markdown cell, without its marks. This is not a full markdown reader: it knows
// headings, paragraphs, lists, tables, code blocks, formulas, emphasis, links and pictures.
// Anything else stays as it was typed. HTML tags are dropped and never interpreted.

import { withoutEntities } from './html-entities.ts';
import { plainMath } from './math-text.ts';

export interface MarkdownSection {
  // Null for the text before the first heading.
  heading: string | null;
  // 1 for '#', 2 for '##'; 0 without a heading.
  level: number;
  paragraphs: string[];
  // Pictures are not read; they are counted, so that they can be named as left out.
  pictureCount: number;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s|$)/;
// A line under a text that makes it a heading; on its own, '---' draws a line and says nothing.
const UNDERLINE = /^ {0,3}(=+|-{2,})\s*$/;
const DRAWN_LINE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const BULLET = /^\s*[-*+]\s+/;
const NUMBERED = /^\s*\d{1,9}[.)]\s/;
const TABLE_ROW = /^\s*\|/;
const TABLE_RULE = /^[\s|:-]+$/;
const CODE_TAB = '    ';

const FORMULA_START = /^\s*(?:\$\$|\\begin\{)/;
const FORMULA_END = /\$\$\s*$|\\end\{[A-Za-z]+\*?\}\s*$/;

function isWholeFormula(line: string): boolean {
  return line.indexOf('$$') !== line.lastIndexOf('$$') || line.includes('\\end{');
}

// A formula of several lines, without the marks around it.
function formulaText(typed: string): string {
  const formula = typed.trim().replace(/^\$\$|\$\$$/g, '');
  return plainMath(formula) ?? typed.trim();
}

export function markdownSections(source: string): MarkdownSection[] {
  const sections: MarkdownSection[] = [];
  let section: MarkdownSection = { heading: null, level: 0, paragraphs: [], pictureCount: 0 };
  // The marks that opened the block of code; only as many of the same marks close it.
  let openFence: string | null = null;
  // The lines of a formula that goes over several lines, while inside one.
  let openFormula: string[] | null = null;
  let isInsideTable = false;
  // True when the next plain line continues the last paragraph.
  let isParagraphOpen = false;

  const closeSection = (): void => {
    if (section.heading !== null || section.paragraphs.length > 0 || section.pictureCount > 0) {
      sections.push(section);
    }
  };
  const addText = (text: string, continues: boolean): void => {
    const last = section.paragraphs.length - 1;
    if (text !== '' && continues && last >= 0) {
      section.paragraphs[last] = `${section.paragraphs[last]} ${text}`;
    } else if (text !== '') {
      section.paragraphs.push(text);
    }
  };

  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  for (const [index, line] of lines.entries()) {
    const [, marks, afterMarks = ''] = FENCE.exec(line) ?? [];
    if (openFence !== null) {
      if (marks?.startsWith(openFence) && afterMarks.trim() === '') {
        openFence = null;
      } else {
        addText(line.replaceAll('\t', CODE_TAB).trimEnd(), false);
      }
      continue;
    }
    if (marks !== undefined) {
      openFence = marks;
      isParagraphOpen = false;
      continue;
    }
    if (openFormula !== null) {
      openFormula.push(line);
      if (FORMULA_END.test(line)) {
        addText(formulaText(openFormula.join(' ')), false);
        openFormula = null;
      }
      continue;
    }
    if (FORMULA_START.test(line) && !isWholeFormula(line)) {
      openFormula = [line];
      isParagraphOpen = false;
      continue;
    }
    const underline = isParagraphOpen ? UNDERLINE.exec(line)?.[1] : undefined;
    const underlined = section.paragraphs.at(-1);
    if (underline !== undefined && underlined !== undefined && !underlined.startsWith('• ')) {
      section.paragraphs.pop();
      closeSection();
      section = { heading: underlined, level: underline.startsWith('=') ? 1 : 2, paragraphs: [], pictureCount: 0 };
      isParagraphOpen = false;
      continue;
    }
    if (DRAWN_LINE.test(line)) {
      isParagraphOpen = false;
      continue;
    }
    const headingMarks = HEADING.exec(line)?.[1];
    if (headingMarks !== undefined) {
      closeSection();
      section = { heading: headingText(line), level: headingMarks.length, paragraphs: [], pictureCount: countPictures(line) };
      isParagraphOpen = false;
      continue;
    }
    section.pictureCount += countPictures(line);
    // A table may leave out the bars at its sides; then the ruled line under its first row tells.
    const nextLine = lines[index + 1] ?? '';
    const startsTable = line.includes('|') && nextLine.includes('|') && nextLine.includes('-') && TABLE_RULE.test(nextLine);
    isInsideTable = startsTable || (isInsideTable && line.includes('|'));
    if (line.trim() === '') {
      isParagraphOpen = false;
    } else if (isInsideTable || TABLE_ROW.test(line)) {
      addText(TABLE_RULE.test(line) ? '' : tableRowText(line), false);
      isParagraphOpen = false;
    } else if (BULLET.test(line)) {
      addText(`• ${plainText(line.replace(BULLET, ''))}`, false);
      isParagraphOpen = true;
    } else {
      addText(plainText(line), isParagraphOpen && !NUMBERED.test(line));
      isParagraphOpen = true;
    }
  }
  if (openFormula !== null) {
    addText(formulaText(openFormula.join(' ')), false);
  }
  closeSection();
  return sections;
}

// '## Costs ##' may end with the same marks.
function headingText(line: string): string {
  const words = line.trim().split(/\s+/).slice(1);
  if (/^#+$/.test(words.at(-1) ?? '')) {
    words.pop();
  }
  return plainText(words.join(' '));
}

const EMPTY_CELL = '–';

function tableRowText(line: string): string {
  // An empty cell keeps its place, or the next value would stand under the wrong name.
  const inner = line.trim().replace(/^\|/, '');
  const cells = inner.split(/(?<!\\)\|/);
  if (inner.endsWith('|') && !inner.endsWith('\\|') && cells.length > 1 && line.trim().startsWith('|')) {
    cells.pop();
  }
  return cells.map((cell) => plainText(cell) || EMPTY_CELL).join(' | ');
}

// In every pattern below the repeated part cannot contain the sign that starts it, so a hostile
// line of a hundred thousand such signs is still read in one pass.
const PICTURE = /!\[[^[\]]*\](?:\([^()]*(?:\([^()]*\)[^()]*)?\)|\[[^[\]]*\])|<img\b[^<>]*>/gi;
const LINK = /\[([^[\]]*)\]\([^()]*\)/g;
// Only tags that people use in notebooks, so that 'p<alpha and q>beta' stays as it is.
const HTML_TAG =
  /<!--[^<>]*-->|<\/?(?:a|b|i|u|p|s|br|hr|h[1-6]|em|strong|small|sub|sup|mark|code|pre|kbd|span|div|center|font|section|article|blockquote|details|summary|ul|ol|li|dl|dt|dd|table|thead|tbody|tfoot|tr|td|th|caption|figure|figcaption|script|style|iframe|video|audio|source|svg|button|input|label|form)(?:\s[^<>]*)?\/?>/gi;
const INLINE_CODE = /`+([^`]*)`+/g;
// Marks count only outside words, so 'total_sales_net' and '2**3' are left alone.
const EMPHASIS = [
  /(?<![\w*])\*\*(?=\S)([^*]*)\*\*(?![\w*])/g,
  /(?<![\w*])\*(?=\S)([^*]*)\*(?![\w*])/g,
  /(?<!\w)__(?=\S)([^_]*)__(?!\w)/g,
  /(?<!\w)_(?=\S)([^_]*)_(?!\w)/g,
];
const ESCAPED_SIGN = /\\([\\`*_{}[\]()#+\-.!|<>~$])/g;
// '$x$' or '$$x$$' inside a line. In '$5 and $10' the second sign follows a space, so it is money.
const INLINE_MATH = /(?<!\\)(\$\$?)(?!\s*\$)([^$]*)\1(?!\d)/g;

function countPictures(line: string): number {
  return line.match(PICTURE)?.length ?? 0;
}

// Code and signs after a backslash are to be shown as typed. They are taken out first and put
// back last, so that nothing in them is read as a mark. A sign that no text has holds the place.
const HELD_PLACE = /\ue000(\d+)\ue001/g;

function plainText(line: string): string {
  const held: string[] = [];
  const hold = (_match: string, typed: string): string => `\ue000${held.push(typed) - 1}\ue001`;
  let text = line.replace(/[\ue000\ue001]/g, '').replace(INLINE_CODE, hold);
  text = text.replace(INLINE_MATH, (typed: string, marks: string, formula: string) => {
    const isMoney = marks === '$' && /^\s|\s$/.test(formula);
    return isMoney ? typed : hold('', plainMath(formula) ?? typed);
  });
  text = text.replace(ESCAPED_SIGN, hold);
  text = text.replace(PICTURE, ' ').replace(LINK, '$1').replace(HTML_TAG, ' ');
  for (const mark of EMPHASIS) {
    text = text.replace(mark, '$1');
  }
  text = withoutEntities(text);
  text = text.replace(HELD_PLACE, (_match, index: string) => held[Number(index)] ?? '');
  return text.split(/\s+/).filter((word) => word !== '').join(' ');
}
