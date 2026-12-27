// The words of a markdown cell, without its marks. This is not a full markdown reader: it knows
// headings, paragraphs, lists, tables, code blocks, formulas, emphasis, links and pictures.
// Anything else stays as it was typed. HTML tags are dropped and never interpreted.

import { withoutEntities } from './html-entities.ts';
import { plainMath } from './math-text.ts';
import { withRaisedSigns } from './raised-text.ts';

export interface MarkdownSection {
  // Null for the text before the first heading.
  heading: string | null;
  // 1 for '#', 2 for '##'; 0 without a heading.
  level: number;
  paragraphs: string[];
  // Pictures are not read; they are counted, so that they can be named as left out.
  pictureCount: number;
}

const FENCE = /^ {0,3}(?:(`{3,})([^`]*)|(~{3,})(.*))$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s|$)/;
// A line under a text that makes it a heading; on its own, '---' draws a line and says nothing.
const UNDERLINE = /^ {0,3}(=+|-{2,})\s*$/;
const DRAWN_LINE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const BULLET = /^\s*[-*+]\s+/;
const NUMBERED = /^\s*\d{1,9}[.)]\s/;
const TABLE_ROW = /^\s*\|/;
const TABLE_RULE = /^[\s|:-]+$/;
const CODE_TAB = '    ';

// A formula that starts a line: with '$$', or with a frame such as '\\begin{equation}'.
const FORMULA_START = /^\s*(?:\$\$|\\begin\{([A-Za-z]{1,30}\*?)\})/;
const MAX_FORMULA_LINES = 60;

interface FormulaBlock {
  text: string;
  textAfter: string;
  nextLine: number;
}

// Null when no formula starts at this line, or it is never closed; then the lines are read as
// ordinary text, so that nothing after a forgotten mark is lost.
function formulaAt(lines: string[], start: number): FormulaBlock | null {
  const firstLine = lines[start] ?? '';
  const opening = FORMULA_START.exec(firstLine);
  if (opening === null) {
    return null;
  }
  const frame = opening[1];
  const closingMark = frame === undefined ? '$$' : `\\end{${frame}}`;
  const typed: string[] = [];
  let rest = frame === undefined ? firstLine.slice(opening[0].length) : firstLine;
  for (let index = start; index < Math.min(lines.length, start + MAX_FORMULA_LINES); index += 1) {
    const line = index === start ? rest : (lines[index] ?? '');
    if (index > start && line.trim() === '') {
      return null; // Jupyter, too, ends a formula at an empty line
    }
    const end = line.indexOf(closingMark);
    if (end !== -1) {
      const formula = [...typed, line.slice(0, end) + (frame === undefined ? '' : closingMark)].join('\n').trim();
      rest = line.slice(end + closingMark.length);
      const asTyped = frame === undefined ? `$$ ${formula} $$` : formula;
      return { text: plainMath(formula) ?? asTyped.split(/\s+/).join(' '), textAfter: rest, nextLine: index + 1 };
    }
    typed.push(line);
  }
  return null;
}

export function markdownSections(source: string): MarkdownSection[] {
  const sections: MarkdownSection[] = [];
  let section: MarkdownSection = { heading: null, level: 0, paragraphs: [], pictureCount: 0 };
  // The marks that opened the block of code; only as many of the same marks close it.
  let openFence: string | null = null;
  // The first line after a formula of several lines, once one was read.
  let resumeAt = 0;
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
    if (index < resumeAt) {
      continue;
    }
    const [, ticks, afterTicks, tildes, afterTildes] = FENCE.exec(line) ?? [];
    const marks = ticks ?? tildes;
    const afterMarks = afterTicks ?? afterTildes ?? '';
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
    const formula = formulaAt(lines, index);
    if (formula !== null) {
      addText(formula.text, false);
      addText(plainText(formula.textAfter), false);
      section.pictureCount += countPictures(formula.textAfter);
      resumeAt = formula.nextLine;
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
  /<!--[^<>]*-->|<\/?(?:a|b|i|u|p|s|br|hr|h[1-6]|em|strong|small|sub|sup|mark|code|pre|kbd|span|div|center|font|section|article|blockquote|details|summary|ul|ol|li|dl|dt|dd|table|thead|tbody|tfoot|tr|td|th|caption|figure|figcaption|script|style|iframe|video|audio|source|svg|button|input|label|form)(?:\s{1,5}(?:[a-zA-Z:-]{1,40}\s{0,5}=|(?:open|hidden|controls|disabled|checked)(?=[\s/>]))[^<>]*)?\s{0,5}\/?>/gi;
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
  // What is held can itself hold something, such as code between two dollar signs.
  const putBack = (text: string): string => text.replace(HELD_PLACE, (_match, index: string) => held[Number(index)] ?? '');
  const hold = (_match: string, typed: string): string => `\ue000${held.push(putBack(typed)) - 1}\ue001`;
  let text = line.replace(/[\ue000\ue001]/g, '').replace(INLINE_CODE, hold);
  text = text.replace(INLINE_MATH, (typed: string, marks: string, formula: string) => {
    // '$5 for basic, and 10$' is money too: it starts with a number and holds words, or code.
    const hasWords = /^\d[^\\]*$/.test(formula) && /[A-Za-z]{2}/.test(formula);
    const isMoney = marks === '$' && (/^\s|\s$|\ue000/.test(formula) || hasWords);
    return isMoney ? typed : hold('', plainMath(formula) ?? typed);
  });
  text = text.replace(ESCAPED_SIGN, hold);
  text = withRaisedSigns(text.replace(PICTURE, ' ').replace(LINK, '$1')).replace(HTML_TAG, ' ');
  for (const mark of EMPHASIS) {
    text = text.replace(mark, '$1');
  }
  text = withoutEntities(text);
  text = putBack(text);
  return text.split(/\s+/).filter((word) => word !== '').join(' ');
}
