// What a document reader gives: the document's own words as a list of blocks, in reading order.
// blocksToMaterial then makes passages of them, the same way for every kind of document.
import { DeckReadError } from '../errors.ts';
import { sha256Hex } from '../pptx/assets.ts';
import {
  cleanSourceText,
  MAX_PASSAGES,
  MAX_SOURCE_CHARACTERS,
  parseSourceMaterial,
  SOURCE_MATERIAL_VERSION,
  splitIntoPassageTexts,
  tableText,
} from '../../../../packages/contracts/src/source-material.ts';
import type { MaterialGap, Passage, SourceMaterial } from '../../../../packages/contracts/src/source-material.ts';
import { clipped } from '../../../../packages/contracts/src/printable-text.ts';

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

interface OpenHeading {
  level: number;
  text: string;
  anchor?: string;
}

type PassageDraft = Pick<Passage, 'kind' | 'text' | 'rows' | 'section'> & { anchor?: string };

export function blocksToMaterial(read: ReadBlocks, kind: 'document' | 'web_page', bytes: Uint8Array, origin: DocumentOrigin): SourceMaterial {
  const filename = oneLine(origin.filename, 300) || 'document';
  const title = oneLine(read.title ?? '', MAX_TITLE) || oneLine(filename, MAX_TITLE);
  const gaps = [...read.gaps];
  const drafts = keptWithinLimits(joinedNeighbours(draftsOf(read.blocks)), gaps);
  if (drafts.length === 0) {
    throw new DeckReadError('nothing_to_show', 'no text was found in it');
  }

  const pageUrl = origin.url !== undefined && origin.url.startsWith('https://') && origin.url.length <= MAX_URL ? origin.url : undefined;
  const sha256 = sha256Hex(bytes);
  const reading = parseSourceMaterial({
    schema_version: SOURCE_MATERIAL_VERSION,
    id: `src_${sha256.slice(0, 16)}`,
    kind,
    title,
    origin: { filename, sha256, ...(pageUrl === undefined ? {} : { url: pageUrl }), ...(origin.readAt === undefined ? {} : { read_at: origin.readAt }) },
    passages: drafts.map((draft, index) => passageOf(draft, index + 1, title, pageUrl)),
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
  const spotUrl = pageUrl === undefined || draft.anchor === undefined ? pageUrl : `${pageUrl}#${encodeURIComponent(draft.anchor)}`;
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

function draftsOf(blocks: Block[]): PassageDraft[] {
  const drafts: PassageDraft[] = [];
  let headings: OpenHeading[] = [];
  for (const block of blocks) {
    if (block.kind === 'heading') {
      const heading = oneLine(block.text, MAX_TITLE);
      if (heading !== '') {
        // A heading closes the ones of its own level and below.
        headings = [...headings.filter((open) => open.level < block.level), { level: block.level, text: heading, anchor: block.anchor }];
      }
      continue;
    }
    const place = { section: headings.map((open) => open.text).slice(-MAX_SECTIONS), anchor: headings.at(-1)?.anchor };
    if (block.kind === 'table') {
      drafts.push(...tableDrafts(block.rows).map((table) => ({ ...table, ...place })));
      continue;
    }
    for (const text of splitIntoPassageTexts(cleanSourceText(block.text))) {
      drafts.push({ kind: block.kind, text, ...place });
    }
  }
  return drafts.filter((draft) => draft.text.trim() !== '');
}

// A table that fits keeps its cells too; of a larger one only the lines are kept, in pieces.
function tableDrafts(rows: string[][]): Pick<PassageDraft, 'kind' | 'text' | 'rows'>[] {
  const cleaned = rows.map((row) => row.map((cell) => oneLine(cell, Infinity))).filter((row) => row.some((cell) => cell !== ''));
  const pieces = splitIntoPassageTexts(tableText(cleaned));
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

function keptWithinLimits(drafts: PassageDraft[], gaps: MaterialGap[]): PassageDraft[] {
  const kept: PassageDraft[] = [];
  let characters = 0;
  for (const draft of drafts) {
    characters += draft.text.length;
    if (kept.length === MAX_PASSAGES || characters > MAX_SOURCE_CHARACTERS) {
      const place = draft.section.at(-1) ?? 'the end';
      gaps.push({ place, code: 'rest_left_out', reason: `the document is longer than can be read, so everything from ${JSON.stringify(place)} on was left out` });
      break;
    }
    kept.push(draft);
  }
  return kept;
}

function oneLine(text: string, maxLength: number): string {
  const line = cleanSourceText(text).replace(/\s+/g, ' ').trim();
  return line.length <= maxLength ? line : clipped(line, Math.floor(maxLength / 2) - 1).trim();
}

// 'the document holds 3 pictures, which were left out', as a gap; none when there are none.
export function leftOutGap(count: number, one: string, many: string, code: string): MaterialGap[] {
  if (count === 0) {
    return [];
  }
  const reason = count === 1 ? `one ${one} was left out, because only text is read` : `${count} ${many} were left out, because only text is read`;
  return [{ place: 'the whole document', code, reason }];
}
