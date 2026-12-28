// What a document reader gives: the document's own words as a list of blocks, in reading order.
// blocksToMaterial then makes passages of them, the same way for every kind of document.
import { DeckReadError } from '../errors.ts';
import { sha256Hex } from '../pptx/assets.ts';
import {
  cleanSourceText,
  MAX_PASSAGES,
  MAX_SOURCE_BYTES,
  MAX_SOURCE_CHARACTERS,
  parseSourceMaterial,
  SOURCE_MATERIAL_VERSION,
  splitIntoPassageTexts,
} from '../../../../packages/contracts/src/source-material.ts';
import type { MaterialGap, Passage, SourceMaterial } from '../../../../packages/contracts/src/source-material.ts';
import { clipped, printableJson } from '../../../../packages/contracts/src/printable-text.ts';
import { tidyBlanks } from './tidy-blanks.ts';

export type Block =
  // `anchor` is the name after '#' that opens a web page at this heading.
  | { kind: 'heading'; level: number; text: string; anchor?: string }
  | { kind: 'text' | 'list' | 'code'; text: string }
  // The header row first.
  | { kind: 'table'; rows: string[][] };

export interface ReadBlocks {
  // Null when the document names none.
  title: string | null;
  blocks: Block[];
  gaps: MaterialGap[];
}

export interface DocumentOrigin {
  filename: string;
  // Where it was fetched from, for people to open.
  url?: string;
  readAt?: string;
}

// Short neighbours of one kind are joined up to this length, so that a passage says something.
const JOINED_CHARACTERS = 1_500;
const MAX_TITLE = 200;
const MAX_SECTIONS = 6;
const MAX_ROWS = 200;
const MAX_COLUMNS = 30;
const MAX_CELL = 300;
const MAX_URL = 2_000;
// Leaves room for what stands around the passages in the file: the title, the origin and the gaps.
const MAX_PASSAGE_BYTES = MAX_SOURCE_BYTES - 1_000_000;

interface OpenHeading {
  level: number;
  text: string;
  anchor?: string;
}

type PassageDraft = Pick<Passage, 'kind' | 'text' | 'rows' | 'section'> & { anchor?: string };

// The name and the address as the material records them. An address that people cannot open safely,
// or that is too long, is left out.
export function documentPlace(origin: DocumentOrigin): { filename: string; url: string | undefined } {
  const isUsable = origin.url !== undefined && origin.url.startsWith('https://') && origin.url.length <= MAX_URL;
  return { filename: oneLine(origin.filename, 300) || 'document', url: isUsable ? origin.url : undefined };
}

export function blocksToMaterial(read: ReadBlocks, kind: 'document' | 'web_page', bytes: Uint8Array, origin: DocumentOrigin): SourceMaterial {
  const { filename, url: pageUrl } = documentPlace(origin);
  const title = oneLine(read.title ?? '', MAX_TITLE) || oneLine(filename, MAX_TITLE);
  const gaps = [...read.gaps];
  const drafts = joinedNeighbours(draftsOf(read.blocks, title));
  const passages = keptWithinLimits(drafts.map((draft, index) => passageOf(draft, index + 1, title, pageUrl)), gaps);
  if (passages.length === 0) {
    throw new DeckReadError('nothing_to_show', 'no text was found in it');
  }
  const sha256 = sha256Hex(bytes);
  const reading = parseSourceMaterial({
    schema_version: SOURCE_MATERIAL_VERSION,
    id: `src_${sha256.slice(0, 16)}`,
    kind,
    title,
    origin: { filename, sha256, ...(pageUrl === undefined ? {} : { url: pageUrl }), ...(origin.readAt === undefined ? {} : { read_at: origin.readAt }) },
    passages,
    gaps,
  });
  if (reading.status === 'refused') {
    // The limits above are the format's own, so this is a fault of the reader.
    throw new Error(reading.reason);
  }
  return reading.material;
}

function passageOf(draft: PassageDraft, number: number, title: string, pageUrl: string | undefined): Passage {
  const heading = draft.section.at(-1);
  const locator = heading === undefined ? 'start' : `section ${heading}`;
  const spotUrl = pageUrl === undefined || draft.anchor === undefined ? pageUrl : `${pageUrl}#${encodeURIComponent(cleanSourceText(draft.anchor))}`;
  return {
    id: `p${number}`,
    kind: draft.kind,
    section: draft.section,
    text: draft.text,
    ...(draft.rows === undefined ? {} : { rows: draft.rows }),
    source: { kind: 'document', name: title, locator },
    ...(spotUrl === undefined ? {} : { url: spotUrl.length <= MAX_URL ? spotUrl : pageUrl }),
  };
}

function draftsOf(blocks: Block[], title: string): PassageDraft[] {
  const drafts: PassageDraft[] = [];
  let headings: OpenHeading[] = [];
  // The last heading, while nothing has come under it. If nothing does, its words are a passage of
  // their own: some documents say what matters in headings alone.
  let bare: OpenHeading | null = null;
  const placeUnder = (open: OpenHeading[]): Pick<PassageDraft, 'section' | 'anchor'> => ({ section: open.map(({ text }) => text).slice(-MAX_SECTIONS), anchor: open.at(-1)?.anchor });
  const keepBareHeading = (): void => {
    if (bare !== null && bare.text !== title) {
      drafts.push({ kind: 'text', text: bare.text, ...placeUnder(headings.slice(0, -1)), anchor: bare.anchor });
    }
    bare = null;
  };
  for (const block of blocks) {
    if (block.kind === 'heading') {
      const heading: OpenHeading = { level: block.level, text: oneLine(block.text, MAX_TITLE), anchor: block.anchor };
      if (heading.text !== '') {
        const isUnderLast = (headings.at(-1)?.level ?? 0) < heading.level;
        if (!isUnderLast) {
          keepBareHeading();
        }
        // A heading closes the ones of its own level and below.
        headings = [...headings.filter((open) => open.level < heading.level), heading];
        bare = heading;
      }
      continue;
    }
    if (block.kind === 'table' || block.text.trim() !== '') {
      bare = null;
    }
    const place = placeUnder(headings);
    if (block.kind === 'table') {
      drafts.push(...tableDrafts(block.rows).map((table) => ({ ...table, ...place })));
      continue;
    }
    for (const text of splitIntoPassageTexts(cleanSourceText(withoutBlankRuns(block.text)))) {
      drafts.push({ kind: block.kind, text, ...place });
    }
  }
  keepBareHeading();
  return drafts.filter((draft) => draft.text.trim() !== '');
}

// At most three empty lines in a row. More say nothing, and cleaning a text with a hundred
// thousand of them takes seconds.
function withoutBlankRuns(text: string): string {
  let blankCount = 0;
  const lines = text.split(/\r\n?|\n/).filter((line) => {
    blankCount = line.trim() === '' ? blankCount + 1 : 0;
    return blankCount <= 3;
  });
  return lines.join('\n');
}

// A table that fits keeps its cells too; of a larger one only the lines are kept, in pieces.
function tableDrafts(rows: string[][]): Pick<PassageDraft, 'kind' | 'text' | 'rows'>[] {
  const cleaned = rows.map((row) => row.map((cell) => oneLine(cell, Infinity))).filter((row) => row.some((cell) => cell !== ''));
  // As tableText writes it, but with the blanks that group the digits of a number.
  const pieces = splitIntoPassageTexts(cleaned.map((row) => row.join(' | ')).join('\n'));
  const isWhole = pieces.length === 1 && cleaned.length >= 2 && cleaned.length <= MAX_ROWS;
  const fits = isWhole && cleaned.every((row) => row.length <= MAX_COLUMNS && row.every((cell) => cell.length <= MAX_CELL));
  return pieces.map((text) => ({ kind: 'table', text, ...(fits ? { rows: cleaned } : {}) }));
}

function joinedNeighbours(drafts: PassageDraft[]): PassageDraft[] {
  const joined: PassageDraft[] = [];
  for (const draft of drafts) {
    const last = joined.at(-1);
    const isAlike = last !== undefined && last.kind === draft.kind && (draft.kind === 'text' || draft.kind === 'list');
    const isSamePlace = last !== undefined && last.section.length === draft.section.length && last.section.every((name, index) => name === draft.section[index]);
    if (isAlike && isSamePlace && last.text.length + draft.text.length <= JOINED_CHARACTERS) {
      last.text += `${draft.kind === 'list' ? '\n' : '\n\n'}${draft.text}`;
    } else {
      joined.push({ ...draft });
    }
  }
  return joined;
}

function keptWithinLimits(passages: Passage[], gaps: MaterialGap[]): Passage[] {
  let characters = 0;
  let bytes = 0;
  for (const [index, passage] of passages.entries()) {
    characters += passage.text.length;
    // As it will stand in the file: names, addresses and cells take room besides the text.
    bytes += Buffer.byteLength(printableJson([[passage]], 2));
    if (index === MAX_PASSAGES || characters > MAX_SOURCE_CHARACTERS || bytes > MAX_PASSAGE_BYTES) {
      const place = passage.section.at(-1) ?? 'the end';
      gaps.push({ place, code: 'rest_left_out', reason: `the document is longer than can be read, so everything from ${JSON.stringify(place)} on was left out` });
      return passages.slice(0, index);
    }
  }
  return passages;
}

function oneLine(text: string, maxLength: number): string {
  const line = tidyBlanks(cleanSourceText(text));
  return line.length <= maxLength ? line : clipped(line, Math.floor(maxLength / 2) - 1).trim();
}

// Such as '3 pictures were left out, because only text is read'; none when there are none.
export function leftOutGap(count: number, one: string, many: string, code: string, why = 'only text is read'): MaterialGap[] {
  if (count === 0) {
    return [];
  }
  const reason = count === 1 ? `one ${one} was left out, because ${why}` : `${count} ${many} were left out, because ${why}`;
  return [{ place: 'the whole document', code, reason }];
}

export function cutTablesGap(count: number): MaterialGap[] {
  if (count === 0) {
    return [];
  }
  const reason = count === 1 ? 'one table is larger than can be read, so part of it was left out' : `${count} tables are larger than can be read, so parts of them were left out`;
  return [{ place: 'the whole document', code: 'tables_cut', reason }];
}
