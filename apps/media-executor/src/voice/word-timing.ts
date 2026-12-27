// Word times for captions, from the character times a voice service reports. The times come
// from the network, and later from a file, so they are checked both when made and when used.
// A problem is never an error: captions are then timed by word count, and the reason is shown.
import { z } from 'zod';
import { normalizeCaptionText } from '../../../../packages/render/src/captions.ts';
import type { SpokenWord } from '../../../../packages/render/src/scene-timing.ts';

export interface CharacterTiming {
  characters: string[];
  startSeconds: number[];
  endSeconds: number[];
}

export const TimedWordSchema = z.object({ text: z.string(), start_ms: z.number().int().min(0), end_ms: z.number().int().min(0) });
export type TimedWord = z.output<typeof TimedWordSchema>;

// The service rounds its times on its own, so the last word may end this much after the clip.
const END_TOLERANCE_MS = 100;

interface CharacterSpan {
  text: string;
  start: number;
  end: number;
}

// One span for each entry, or null when a time is not a number, is negative, or goes back.
function orderedSpans(timing: CharacterTiming): CharacterSpan[] | null {
  const spans: CharacterSpan[] = [];
  let previousStart = 0;
  for (const [index, text] of timing.characters.entries()) {
    const start = timing.startSeconds[index] ?? Number.NaN;
    const end = timing.endSeconds[index] ?? Number.NaN;
    // Every comparison with NaN is false, so NaN is refused here too.
    const isInOrder = start >= previousStart && end >= start && Number.isFinite(end);
    if (!isInOrder) {
      return null;
    }
    spans.push({ text, start, end });
    previousStart = start;
  }
  return spans;
}

// `text` is what was sent: words parted by single spaces.
export function wordsFromCharacters(text: string, timing: CharacterTiming): { words: TimedWord[] } | { problem: string } {
  const count = timing.characters.length;
  if (timing.startSeconds.length !== count || timing.endSeconds.length !== count) {
    return { problem: 'its lists of characters and times do not have the same length' };
  }
  if (timing.characters.join('') !== text) {
    return { problem: 'its characters are not the text that was sent' };
  }
  const spans = orderedSpans(timing);
  if (spans === null) {
    return { problem: 'its times are not in order' };
  }

  const words: TimedWord[] = [];
  let current: CharacterSpan | null = null;
  for (const span of [...spans, { text: ' ', start: 0, end: 0 }]) {
    if (span.text !== ' ') {
      current = current === null ? { ...span } : { text: current.text + span.text, start: current.start, end: Math.max(current.end, span.end) };
    } else if (current !== null) {
      words.push({ text: current.text, start_ms: Math.round(current.start * 1000), end_ms: Math.round(current.end * 1000) });
      current = null;
    }
  }
  return { words };
}

// The times of a saved clip, for the narration and the clip as they are now.
export function checkWordTimes(narration: string, words: readonly TimedWord[], durationMs: number): { words: SpokenWord[] } | { problem: string } {
  const spokenText = words.map((word) => word.text).join(' ');
  if (spokenText !== normalizeCaptionText(narration)) {
    return { problem: 'they belong to another text' };
  }
  let previousStart = 0;
  const checked: SpokenWord[] = [];
  for (const word of words) {
    if (word.start_ms < previousStart || word.end_ms < word.start_ms) {
      return { problem: 'they are not in order' };
    }
    if (word.end_ms > durationMs + END_TOLERANCE_MS) {
      return { problem: 'a word ends after the end of the audio' };
    }
    checked.push({ startMs: Math.min(word.start_ms, durationMs), endMs: Math.min(word.end_ms, durationMs) });
    previousStart = word.start_ms;
  }
  return { words: checked };
}
