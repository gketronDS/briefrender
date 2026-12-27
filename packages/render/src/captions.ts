// Caption cues, cut once from a scene's narration text (D10). The reference has no captions,
// so these rules are new: at most 2 lines a cue; a line at most 42 characters and no wider
// than 35 em in the pinned font; breaks between words; a line that ends a sentence ends its cue;
// cues share the scene's frames by word count and fill it exactly, unless the voice reported when
// each word is spoken (captions-by-word.ts).
import type { CaptionStyle, CueLine } from '../../contracts/src/render-manifest.ts';
import { cueTimesFromWords } from './captions-by-word.ts';
import { textWidthEm, uncoveredCharacters, undrawnTextWidthEm } from './font-metrics.ts';
import type { FontMetrics } from './font-metrics.ts';
import { roundHalfToEven } from './frame-time.ts';
import type { SpokenWord } from './scene-timing.ts';

export const CAPTION_STYLE: CaptionStyle = {
  // 2/45 of the frame height: 48 px at 1080p, 32 px at 720p.
  font_size: 2 / 45,
  line_height: 1.3,
  max_lines: 2,
  max_chars_per_line: 42,
  max_line_width_em: 35,
  safe_margin: 0.05,
  padding_x_em: 0.5,
  padding_y_em: 0.35,
  // Black, white or gray only: FFmpeg draws other colours over the video slightly shifted.
  text_color: '#ffffff',
  band_color: '#000000',
  // 0.6 let a white slide's labels show through the text; 0.75 does not (measured).
  band_opacity: 0.75,
};

// A line ending in . ! or ?, possibly followed by closing quotes or brackets.
export const SENTENCE_END = /[.!?]["'”’)\]]*$/;

// Every run of white space (tabs and line breaks included) becomes one space, so a drawn
// line never holds a line break (FFmpeg would start a new line on it).
export function normalizeCaptionText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// Scene-local frames, end exclusive.
export interface SceneCue {
  startFrame: number;
  endFrame: number;
  lines: CueLine[];
}

export type CaptionProblem =
  | { code: 'uncovered_characters'; characters: string[] }
  | { code: 'narration_too_dense'; cueCount: number; frameCount: number };

// `wordTimingProblem` is present when words were given but could not be used.
export type SceneCuesResult = { ok: true; cues: SceneCue[]; wordTimingProblem?: string } | { ok: false; problem: CaptionProblem };

export interface CutOptions {
  // False when the captions are kept only in the sidecar files: then no character needs to be
  // in the font, and a missing one is measured as one em.
  drawn: boolean;
  // When each word is spoken; without them the cues share the scene by word count.
  words?: readonly SpokenWord[];
}

// One unit of line filling: a word, or a piece of a word too long for one line.
interface Token {
  text: string;
  // The first piece of a too-long word starts its own line.
  startsLine: boolean;
}

interface BuiltLine {
  text: string;
  tokenCount: number;
}

type MeasureEm = (text: string) => number;

function codePointLength(text: string): number {
  return [...text].length;
}

function fitsOneLine(text: string, style: CaptionStyle, measureEm: MeasureEm): boolean {
  return codePointLength(text) <= style.max_chars_per_line && measureEm(text) <= style.max_line_width_em;
}

// A word too long for one line (a URL, a long compound) is cut at the line's limits, code point
// by code point, and continues on the next line. No hyphen is added: a hyphen could read as
// part of the word. (Coordinator's ruling: such a word is not a refusal.)
function splitLongWord(word: string, style: CaptionStyle, measureEm: MeasureEm): Token[] {
  const pieces: Token[] = [];
  let piece = '';
  for (const character of word) {
    const longer = piece + character;
    if (piece !== '' && !fitsOneLine(longer, style, measureEm)) {
      pieces.push({ text: piece, startsLine: pieces.length === 0 });
      piece = character;
    } else {
      piece = longer;
    }
  }
  pieces.push({ text: piece, startsLine: pieces.length === 0 });
  return pieces;
}

function toTokens(words: string[], style: CaptionStyle, measureEm: MeasureEm): Token[] {
  return words.flatMap((word) => {
    if (fitsOneLine(word, style, measureEm)) {
      return [{ text: word, startsLine: false }];
    }
    return splitLongWord(word, style, measureEm);
  });
}

// Greedy filling: a token joins the current line only if the line stays within both limits.
function fillLines(tokens: Token[], style: CaptionStyle, measureEm: MeasureEm): BuiltLine[] {
  const lines: BuiltLine[] = [];
  let current: BuiltLine | null = null;
  for (const token of tokens) {
    const joined: string = current === null ? token.text : `${current.text} ${token.text}`;
    const canJoin = current !== null && !token.startsLine && fitsOneLine(joined, style, measureEm);
    if (current !== null && canJoin) {
      current = { text: joined, tokenCount: current.tokenCount + 1 };
    } else {
      if (current !== null) {
        lines.push(current);
      }
      current = { text: token.text, tokenCount: 1 };
    }
  }
  if (current !== null) {
    lines.push(current);
  }
  return lines;
}

// A cue takes lines until it has max_lines, or a line ends a sentence.
function groupIntoCues(lines: BuiltLine[], style: CaptionStyle): BuiltLine[][] {
  const groups: BuiltLine[][] = [];
  let group: BuiltLine[] = [];
  for (const line of lines) {
    group.push(line);
    const isFull = group.length >= style.max_lines;
    const endsSentence = SENTENCE_END.test(line.text);
    if (isFull || endsSentence) {
      groups.push(group);
      group = [];
    }
  }
  if (group.length > 0) {
    groups.push(group);
  }
  return groups;
}

// Cue k ends at round(frameCount * wordsSoFar / totalWords), and starts where cue k-1 ended,
// so the cues cover the scene's frames exactly, with no gap and no overlap.
function timeCues(groups: BuiltLine[][], frameCount: number, measureEm: MeasureEm): SceneCue[] {
  const totalTokens = groups.flat().reduce((sum, line) => sum + line.tokenCount, 0);
  const cues: SceneCue[] = [];
  let tokensSoFar = 0;
  let startFrame = 0;
  for (const group of groups) {
    tokensSoFar += countTokens(group);
    const endFrame = roundHalfToEven((frameCount * tokensSoFar) / totalTokens);
    const lines = group.map((line) => ({ text: line.text, width_em: measureEm(line.text) }));
    cues.push({ startFrame, endFrame, lines });
    startFrame = endFrame;
  }
  return cues;
}

function countTokens(group: BuiltLine[]): number {
  return group.reduce((sum, line) => sum + line.tokenCount, 0);
}

export function cutSceneCues(
  narration: string,
  frameCount: number,
  style: CaptionStyle,
  metrics: FontMetrics,
  options: CutOptions = { drawn: true },
): SceneCuesResult {
  const text = normalizeCaptionText(narration);
  if (text === '') {
    return { ok: true, cues: [] };
  }
  if (options.drawn) {
    const uncovered = uncoveredCharacters(text, metrics);
    if (uncovered.length > 0) {
      return { ok: false, problem: { code: 'uncovered_characters', characters: uncovered } };
    }
  }
  const measureEm: MeasureEm = options.drawn
    ? (line) => textWidthEm(line, metrics)
    : (line) => undrawnTextWidthEm(line, metrics);

  const tokensByWord = text.split(' ').map((word) => toTokens([word], style, measureEm));
  const tokens = tokensByWord.flat();
  const lines = fillLines(tokens, style, measureEm);
  const groups = groupIntoCues(lines, style);
  const sharedCues = timeCues(groups, frameCount, measureEm);
  if (options.words !== undefined) {
    const piecesPerWord = tokensByWord.map((pieces) => pieces.length);
    const timed = cueTimesFromWords(options.words, piecesPerWord, groups.map(countTokens), frameCount);
    if ('times' in timed) {
      return { ok: true, cues: timed.times.map((times, index) => ({ ...times, lines: sharedCues[index]?.lines ?? [] })) };
    }
    const shared = resultOfSharing(sharedCues, frameCount);
    return shared.ok ? { ...shared, wordTimingProblem: timed.problem } : shared;
  }
  return resultOfSharing(sharedCues, frameCount);
}

function resultOfSharing(cues: SceneCue[], frameCount: number): SceneCuesResult {
  const someCueHasNoFrames = cues.some((cue) => cue.endFrame <= cue.startFrame);
  if (someCueHasNoFrames) {
    return { ok: false, problem: { code: 'narration_too_dense', cueCount: cues.length, frameCount } };
  }
  return { ok: true, cues };
}
