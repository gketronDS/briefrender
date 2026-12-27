// Caption times taken from the words actually spoken. When the words cannot be used, the reason
// is returned and captions.ts shares the scene out by word count instead.
import { FPS } from './frame-time.ts';
import type { SpokenWord } from './scene-timing.ts';

// A cue stays on screen this long after its last word, or until the next cue starts, so it does
// not flicker off in a short pause. One second.
const HOLD_FRAMES = FPS;

interface CueTimes {
  startFrame: number;
  endFrame: number;
}

export type CueTimesResult = { times: CueTimes[] } | { problem: string };

// Rounded down, so a caption is never later than its word.
function frameAtMs(ms: number): number {
  return Math.floor((ms * FPS) / 1000);
}

function wordsAreInOrder(words: readonly SpokenWord[]): boolean {
  let previousStart = 0;
  for (const word of words) {
    // Every comparison with NaN is false, so NaN ends here too.
    const isInOrder = word.startMs >= previousStart && word.endMs >= word.startMs && Number.isFinite(word.endMs);
    if (!isInOrder) {
      return false;
    }
    previousStart = word.startMs;
  }
  return true;
}

// A word too long for one line is drawn as several pieces, which share its time equally.
// `piecesPerWord` says how many pieces each word of the narration has: almost always 1.
function pieceTimes(words: readonly SpokenWord[], piecesPerWord: readonly number[]): SpokenWord[] {
  return words.flatMap((word, wordIndex) => {
    const pieceCount = piecesPerWord[wordIndex] ?? 1;
    const pieceMs = (word.endMs - word.startMs) / pieceCount;
    return Array.from({ length: pieceCount }, (_, piece) => ({
      startMs: word.startMs + piece * pieceMs,
      endMs: word.startMs + (piece + 1) * pieceMs,
    }));
  });
}

// `piecesPerCue` counts the words and pieces of words in each cue, in order.
export function cueTimesFromWords(words: readonly SpokenWord[], piecesPerWord: readonly number[], piecesPerCue: readonly number[], frameCount: number): CueTimesResult {
  if (words.length !== piecesPerWord.length) {
    return { problem: `it has ${words.length} words but ${piecesPerWord.length} were expected` };
  }
  if (!wordsAreInOrder(words)) {
    return { problem: 'its words are not in order' };
  }
  const pieces = pieceTimes(words, piecesPerWord);

  const spans: SpokenWord[] = [];
  let nextPiece = 0;
  for (const pieceCount of piecesPerCue) {
    const first = pieces[nextPiece] as SpokenWord;
    nextPiece += pieceCount;
    const last = pieces[nextPiece - 1] as SpokenWord;
    spans.push({ startMs: first.startMs, endMs: last.endMs });
  }

  const starts = spans.map((span) => frameAtMs(span.startMs));
  // A short breath before the first word shows the first cue at once.
  if ((starts[0] ?? 0) <= HOLD_FRAMES) {
    starts[0] = 0;
  }
  const times: CueTimes[] = [];
  for (const [index, startFrame] of starts.entries()) {
    const nextStart = starts[index + 1] ?? frameCount;
    const endOfHold = frameAtMs((spans[index] as SpokenWord).endMs) + HOLD_FRAMES;
    if (startFrame >= frameCount) {
      return { problem: 'a word is spoken after the end of the scene' };
    }
    if (nextStart <= startFrame) {
      return { problem: 'two captions would start on the same frame' };
    }
    times.push({ startFrame, endFrame: Math.min(nextStart, endOfHold, frameCount) });
  }
  return { times };
}
