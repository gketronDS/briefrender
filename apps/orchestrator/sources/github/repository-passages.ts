// Turns the files that were read into passages: which question each helps to answer, and in which
// order they are most useful. It copies the words and never rewrites them, and it asks nobody.
import { createHash } from 'node:crypto';
import { MAX_PASSAGE_CHARACTERS, cleanSourceText, splitIntoPassageTexts, tableText } from '../../../../packages/contracts/src/source-material.ts';
import type { MaterialGap, Passage } from '../../../../packages/contracts/src/source-material.ts';
import type { ListedFile } from './choose-files.ts';
import { cutText } from './cut-text.ts';
import { readComposeServices, readManifestDescription } from './manifest-lines.ts';
import { readMarkdown, splitLines } from './markdown-blocks.ts';
import type { MarkdownBlock } from './markdown-blocks.ts';
import { readOpeningComment } from './opening-comment.ts';
import type { LineSpan } from './opening-comment.ts';
import { plainWords } from './plain-words.ts';
import { QUESTION_IN_WORDS, REPOSITORY_QUESTIONS, isAboutTheProject, questionOfHeadings, saysForWhom } from './repository-questions.ts';
import type { RepositoryQuestion } from './repository-questions.ts';

// A passage before it is known where the repository stands on GitHub.
export interface Candidate {
  path: string;
  kind: Passage['kind'];
  section: string[];
  text: string;
  rows?: string[][];
  firstLine: number;
  lastLine: number;
  helpsWith: RepositoryQuestion | null;
  // The top heading it stands under, without the document's title.
  chapter: string;
  // True when the rest of its paragraph, list or table was left out.
  isCut: boolean;
}

export interface ReadFile {
  file: ListedFile;
  text: string;
}

export interface FilesRead {
  readme: ReadFile | null;
  guides: ReadFile[];
  manifest: ReadFile | null;
  compose: ReadFile | null;
  parts: { folder: string; read: ReadFile }[];
}

// So that reading the material costs a story step a few cents at most.
export const MOST_PASSAGES = 60;
export const MOST_CHARACTERS = 60_000;
// Long enough for a paragraph or a list with its explanations, short enough to choose between.
const PIECE_CHARACTERS = 1_800;
const MOST_PIECES_OF_A_BLOCK = 2;
// A table of a hundred rows says what it is about in its first ones, and only the first piece
// has the header row.
const MOST_PIECES_OF_A_TABLE = 1;
// So that one long chapter does not push out all the others.
const MOST_OF_A_CHAPTER = 8;
const MAX_SECTION_LENGTH = 200;
const MAX_CELL_LENGTH = 300;
const MAX_CELLS = 30;
const MAX_ROWS = 200;
const MAX_PLACE_LENGTH = 300;
const IS_MARKDOWN = /(?:\.mdx?|\.markdown|(?:^|\/)readme)$/i;

// --- blocks to candidates ----------------------------------------------------------------

function isTableRule(cells: string[]): boolean {
  return cells.every((cell) => /^:?-+:?$/.test(cell));
}

function readCells(line: string): string[] {
  const withoutEdges = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return withoutEdges.split(/(?<!\\)\|/).map((cell) => cell.replaceAll('\\|', '|').replace(/\s+/g, ' ').trim());
}

// The lines in groups that each fit in a passage. Lines stay whole, so that every group has line
// numbers of its own; only a single line that is too long has to be cut.
function splitLinesOf(span: LineSpan, longest: number): LineSpan[] {
  const pieces: LineSpan[] = [];
  let kept: string[] = [];
  let keptLength = 0;
  let nextLine = span.firstLine;
  // `nextLine` is the line after the kept ones. Blank lines at either end belong to no piece.
  const close = () => {
    const first = kept.findIndex((line) => line.trim() !== '');
    const last = kept.findLastIndex((line) => line.trim() !== '');
    if (first !== -1) {
      const firstKept = nextLine - kept.length;
      pieces.push({ text: kept.slice(first, last + 1).join('\n'), firstLine: firstKept + first, lastLine: firstKept + last });
    }
    kept = [];
    keptLength = 0;
  };
  // A tab counts as the four spaces it becomes in a passage.
  for (const line of splitLines(span.text.replaceAll('\t', '    '))) {
    if (keptLength + line.length > longest) {
      close();
    }
    kept.push(line);
    keptLength += line.length + 1;
    nextLine += 1;
  }
  close();
  return pieces;
}

function sectionOf(headings: readonly string[]): string[] {
  const names = headings.map((heading) => cutText(cleanSourceText(heading), MAX_SECTION_LENGTH).trim());
  return names.filter((name) => name !== '');
}

interface Origin {
  path: string;
  chapter: string;
  headings: readonly string[];
  helpsWith: RepositoryQuestion | null;
}

function toCandidates(kind: Passage['kind'], span: LineSpan, origin: Origin): Candidate[] {
  const longest = kind === 'code' ? MAX_PASSAGE_CHARACTERS : PIECE_CHARACTERS;
  const base = { path: origin.path, kind, section: sectionOf(origin.headings), helpsWith: origin.helpsWith, chapter: origin.chapter };
  const mostPieces = kind === 'table' ? MOST_PIECES_OF_A_TABLE : MOST_PIECES_OF_A_BLOCK;
  const allPieces = splitLinesOf(span, longest);
  const pieces = allPieces.slice(0, mostPieces);
  return pieces.flatMap((piece, index): Candidate[] => {
    const lines = { firstLine: piece.firstLine, lastLine: piece.lastLine };
    const isLastOfCutBlock = allPieces.length > pieces.length && index === pieces.length - 1;
    if (kind === 'table') {
      const cells = cleanSourceText(piece.text).split('\n').map(readCells);
      const allRows = cells.filter((row) => !isTableRule(row));
      const rows = allRows.slice(0, MAX_ROWS).map((row) => row.slice(0, MAX_CELLS).map((cell) => cutText(cell, MAX_CELL_LENGTH)));
      const text = cutText(tableText(rows), MAX_PASSAGE_CHARACTERS);
      const isCut = isLastOfCutBlock || text !== tableText(allRows);
      const hasRows = rows.length >= 2;
      return text.trim() === '' ? [] : [{ ...base, ...lines, text, isCut, ...(hasRows ? { rows } : {}) }];
    }
    const texts = splitIntoPassageTexts(cleanSourceText(piece.text));
    const isMarkdownText = (kind === 'text' || kind === 'list') && IS_MARKDOWN.test(origin.path);
    const text = isMarkdownText ? cleanSourceText(plainWords(texts[0] ?? '')) : (texts[0] ?? '');
    return text.trim() === '' ? [] : [{ ...base, ...lines, text, isCut: isLastOfCutBlock || texts.length > 1 }];
  });
}

// --- files to candidates -----------------------------------------------------------------

// The first heading of a document names the document, so it says little about its sections.
function withoutTitle(headings: readonly string[], title: string | null): string[] {
  return title !== null && headings[0] === title ? headings.slice(1) : [...headings];
}

// A quoted box such as "> ### We're hiring" has its heading inside.
function isBoxAboutTheProject(block: MarkdownBlock): boolean {
  const firstLine = block.text.split('\n')[0] ?? '';
  return firstLine.startsWith('>') && isAboutTheProject([firstLine]);
}

function readmeCandidates({ file, text }: ReadFile): Candidate[] {
  const { title, blocks } = readMarkdown(text);
  const nameOfSection = (block: MarkdownBlock) => JSON.stringify(block.headings);
  const sectionsWithCode = new Set(blocks.filter((block) => block.kind === 'code').map(nameOfSection));

  return blocks.flatMap((block) => {
    const headings = withoutTitle(block.headings, title);
    if (isAboutTheProject(headings) || isBoxAboutTheProject(block)) {
      return [];
    }
    const isOpening = headings.length === 0;
    const ofSection = questionOfHeadings(headings) ?? (sectionsWithCode.has(nameOfSection(block)) ? 'how_it_is_used' : null);
    const helpsWith = isOpening ? 'what_it_does' : ofSection;
    return toCandidates(block.kind, block, { path: file.path, chapter: headings[0] ?? '', headings: block.headings, helpsWith });
  });
}

// CONTRIBUTING and the guides for coding agents are mostly about working on the project. Only
// what they say about its structure explains it.
const ONLY_STRUCTURE = /(?:^|\/)(?:contributing|agents|claude)\.mdx?$/i;

function guideCandidates({ file, text }: ReadFile): Candidate[] {
  const { title, blocks } = readMarkdown(text);
  const fileName = (file.path.split('/').at(-1) ?? '').replace(/\.mdx?$/i, '').replaceAll(/[-_]/g, ' ');
  const ofWholeFile = questionOfHeadings([fileName, title ?? '']);
  return blocks.flatMap((block) => {
    const headings = withoutTitle(block.headings, title);
    if (isAboutTheProject(headings) || isBoxAboutTheProject(block)) {
      return [];
    }
    const ofSection = questionOfHeadings(headings);
    if (ONLY_STRUCTURE.test(file.path) && ofSection !== 'main_parts') {
      return [];
    }
    return toCandidates(block.kind, block, { path: file.path, chapter: headings[0] ?? '', headings: block.headings, helpsWith: ofSection ?? ofWholeFile });
  });
}

const IS_MANIFEST = /\.(?:json|toml)$/i;

// The beginning of a text is enough to say what a part is.
function firstOf(candidates: Candidate[]): Candidate | null {
  const first = candidates[0];
  return first === undefined ? null : { ...first, isCut: first.isCut || candidates.length > 1 };
}

// What a part's own file says it is: the opening of its README or guide, its manifest's
// description, or the comment at the top of its program. Null when it does not say.
function partCandidate(folder: string, { file, text }: ReadFile): Candidate | null {
  const origin = { path: file.path, chapter: folder, headings: [folder], helpsWith: 'main_parts' as const };
  if (IS_MARKDOWN.test(file.path)) {
    const { title, blocks } = readMarkdown(text);
    const useful = blocks.filter((block) => (block.kind === 'text' || block.kind === 'list') && !isAboutTheProject(withoutTitle(block.headings, title)));
    const opening = useful[0];
    return opening === undefined ? null : firstOf(toCandidates(opening.kind, opening, { ...origin, headings: [folder, ...opening.headings] }));
  }
  const isManifest = IS_MANIFEST.test(file.path);
  const span = isManifest ? readManifestDescription(file.path, text) : readOpeningComment(text);
  return span === null ? null : firstOf(toCandidates(isManifest ? 'data' : 'text', span, origin));
}

function manifestCandidates({ file, text }: ReadFile): Candidate[] {
  const span = readManifestDescription(file.path, text);
  return span === null ? [] : toCandidates('data', span, { path: file.path, chapter: '', headings: [], helpsWith: 'what_it_does' });
}

function composeCandidates({ file, text }: ReadFile): Candidate[] {
  const services = readComposeServices(text);
  return services.flatMap((span) => toCandidates('data', span, { path: file.path, chapter: 'services', headings: ['services'], helpsWith: 'main_parts' }));
}

// --- choosing and ordering ---------------------------------------------------------------

// The opening stays with "what it does"; any later passage that names its users says who it is
// for, whatever its heading is, unless it explains a part or a step.
function markForWhom(candidates: Candidate[]): Candidate[] {
  const opening = candidates.find((candidate) => candidate.helpsWith === 'what_it_does');
  return candidates.map((candidate) => {
    const isFree = candidate.helpsWith === 'what_it_does' || candidate.helpsWith === null;
    return candidate !== opening && isFree && namesItsUsers(candidate)
      ? { ...candidate, helpsWith: 'who_it_is_for' as const }
      : candidate;
  });
}

// The first passage of every chapter, then every second one, and so on: the beginning of each
// chapter says more about the whole than the end of the first.
function acrossChapters(candidates: Candidate[]): Candidate[] {
  const countByChapter = new Map<string, number>();
  const placed = candidates.map((candidate) => {
    const chapter = JSON.stringify([candidate.path, candidate.chapter]);
    const place = countByChapter.get(chapter) ?? 0;
    countByChapter.set(chapter, place + 1);
    return { candidate, place };
  });
  const kept = placed.filter(({ place }) => place < MOST_OF_A_CHAPTER);
  return kept.sort((one, other) => one.place - other.place).map(({ candidate }) => candidate);
}

// One passage for each question in turn, so that cutting from the end takes from all of them.
// What helps with no question comes last.
function inOrderOfUse(candidates: Candidate[]): Candidate[] {
  const waiting = REPOSITORY_QUESTIONS.map((question) => acrossChapters(candidates.filter((candidate) => candidate.helpsWith === question)));
  const ordered: Candidate[] = [];
  const mostOfAny = Math.max(...waiting.map((list) => list.length));
  for (let round = 0; round < mostOfAny; round += 1) {
    ordered.push(...waiting.flatMap((list) => list.slice(round, round + 1)));
  }
  return [...ordered, ...acrossChapters(candidates.filter((candidate) => candidate.helpsWith === null))];
}

export interface ChosenPassages {
  candidates: Candidate[];
  gaps: MaterialGap[];
}

function namesItsUsers({ kind, text }: Pick<Candidate, 'kind' | 'text'>): boolean {
  return saysForWhom({ kind: kind === 'code' ? 'code' : 'text', text });
}

// `description` is the passage from GitHub's page, or null. It is no candidate, because it is in
// no file, but it takes a place and it can answer a question.
export function choosePassages(files: FilesRead, description: Passage | null): ChosenPassages {
  const gaps: MaterialGap[] = [];
  const parts: Candidate[] = [];
  for (const { folder, read } of files.parts) {
    const candidate = partCandidate(folder, read);
    if (candidate === null) {
      gaps.push(undescribedPart(folder));
    } else {
      parts.push(candidate);
    }
  }
  for (const { file, text } of [files.readme, ...files.guides, ...files.parts.map((part) => part.read)].filter((read) => read !== null)) {
    if (IS_MARKDOWN.test(file.path) && readMarkdown(text).endsInComment) {
      gaps.push({ place: gapPlace(file.path), code: 'comment_not_closed', reason: 'A comment in this file is never closed, so nothing after it was read' });
    }
  }
  const all = markForWhom([
    ...(files.readme === null ? [] : readmeCandidates(files.readme)),
    ...(files.manifest === null ? [] : manifestCandidates(files.manifest)),
    ...files.guides.flatMap(guideCandidates),
    ...parts,
    ...(files.compose === null ? [] : composeCandidates(files.compose)),
  ]);

  const chosen: Candidate[] = [];
  let characters = description?.text.length ?? 0;
  const mostCandidates = MOST_PASSAGES - (description === null ? 0 : 1);
  for (const candidate of inOrderOfUse(all)) {
    const fits = chosen.length < mostCandidates && characters + candidate.text.length <= MOST_CHARACTERS;
    if (fits) {
      chosen.push(candidate);
      characters += candidate.text.length;
    }
  }
  const leftOutCount = all.length - chosen.length;
  if (leftOutCount > 0) {
    const reason = `${leftOutCount} more passages were found in the files that were read, and left out to keep the material short`;
    gaps.push({ place: 'the repository', code: 'passages_left_out', reason });
  }
  const cutCount = chosen.filter((candidate) => candidate.isCut).length;
  if (cutCount > 0) {
    const reason = `${cutCount} long passages hold only the beginning of their list, table or text; the file has the rest`;
    gaps.push({ place: 'the repository', code: 'passages_cut_short', reason });
  }
  const answers = [...chosen, ...(description === null ? [] : [{ helpsWith: description.helps_with, kind: description.kind, text: description.text }])];
  for (const question of REPOSITORY_QUESTIONS) {
    const isAnswered = answers.some((answer) => answer.helpsWith === question || (question === 'who_it_is_for' && namesItsUsers(answer)));
    if (!isAnswered) {
      gaps.push({ place: 'the repository', code: `no_passage_${question}`, reason: `Nothing in the files that were read seems to say ${QUESTION_IN_WORDS[question]}` });
    }
  }
  return { candidates: chosen, gaps };
}

// A path as the place of a gap.
export function gapPlace(path: string): string {
  return cutText(path, MAX_PLACE_LENGTH);
}

export function undescribedPart(folder: string): MaterialGap {
  return { place: gapPlace(folder), code: 'part_not_described', reason: 'No file that was read says what this folder is for' };
}

// The same for the same lines, whenever the commit is read again.
export function passageId({ path, firstLine, lastLine }: Pick<Candidate, 'path' | 'firstLine' | 'lastLine'>): string {
  const digest = createHash('sha256').update(`${path}:${firstLine}-${lastLine}`).digest('hex');
  return `p_${digest.slice(0, 12)}`;
}
