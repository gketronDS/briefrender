// The words of a markdown cell, without its marks. This is not a full markdown reader: it knows
// headings, paragraphs, lists, tables, code blocks, emphasis, links and pictures. Anything else
// stays as it was typed. HTML tags are dropped and never interpreted.

export interface MarkdownSection {
  // Null for the text before the first heading.
  heading: string | null;
  // 1 for '#', 2 for '##'; 0 without a heading.
  level: number;
  paragraphs: string[];
  // Pictures are not read; they are counted, so that they can be named as left out.
  pictureCount: number;
}

const FENCE = /^ {0,3}(```|~~~)/;
const HEADING = /^ {0,3}(#{1,6})\s/;
const BULLET = /^\s*[-*+]\s+/;
const NUMBERED = /^\s*\d{1,9}[.)]\s/;
const TABLE_ROW = /^\s*\|/;
const TABLE_RULE = /^[\s|:-]+$/;

export function markdownSections(source: string): MarkdownSection[] {
  const sections: MarkdownSection[] = [];
  let section: MarkdownSection = { heading: null, level: 0, paragraphs: [], pictureCount: 0 };
  let isInsideFence = false;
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

  for (const line of source.replace(/\r\n?/g, '\n').split('\n')) {
    if (FENCE.test(line)) {
      isInsideFence = !isInsideFence;
      isParagraphOpen = false;
      continue;
    }
    if (isInsideFence) {
      addText(line.trimEnd(), false);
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
    if (line.trim() === '') {
      isParagraphOpen = false;
    } else if (TABLE_ROW.test(line)) {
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

function tableRowText(line: string): string {
  const cells = line.trim().split('|').map((cell) => plainText(cell));
  return cells.filter((cell) => cell !== '').join(' | ');
}

// In every pattern below the repeated part cannot contain the sign that starts it, so a hostile
// line of a hundred thousand such signs is still read in one pass.
const PICTURE = /!\[[^[\]]*\]\([^()]*\)|<img\b[^<>]*>/gi;
const LINK = /\[([^[\]]*)\]\([^()]*\)/g;
const HTML_TAG = /<[/!]?[A-Za-z][^<>]*>/g;
const INLINE_CODE = /`+([^`]*)`+/g;
// Marks count only outside words, so 'total_sales_net' and '2**3' are left alone.
const EMPHASIS = [
  /(?<![\w*])\*\*(?=\S)([^*]*)\*\*(?![\w*])/g,
  /(?<![\w*])\*(?=\S)([^*]*)\*(?![\w*])/g,
  /(?<!\w)__(?=\S)([^_]*)__(?!\w)/g,
  /(?<!\w)_(?=\S)([^_]*)_(?!\w)/g,
];
const ESCAPED_SIGN = /\\([\\`*_{}[\]()#+\-.!|<>~$])/g;
const ENTITIES = new Map([['&nbsp;', ' '], ['&lt;', '<'], ['&gt;', '>'], ['&quot;', '"'], ['&amp;', '&']]);

function countPictures(line: string): number {
  return line.match(PICTURE)?.length ?? 0;
}

function plainText(line: string): string {
  let text = line.replace(PICTURE, ' ').replace(LINK, '$1').replace(HTML_TAG, ' ').replace(INLINE_CODE, '$1');
  for (const mark of EMPHASIS) {
    text = text.replace(mark, '$1');
  }
  text = text.replace(ESCAPED_SIGN, '$1').replace(/&(?:nbsp|lt|gt|quot|amp);/g, (entity) => ENTITIES.get(entity) ?? entity);
  return text.split(/\s+/).filter((word) => word !== '').join(' ');
}
