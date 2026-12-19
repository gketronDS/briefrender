// SPIKE for the first demo; the planned render step replaces it.
//
// Caption cues cut from narration text (decision D10, without font measuring):
// at most 2 lines per cue, a line at most 42 characters, breaks only between words.
// Each cue gets a share of its scene's frames in proportion to its word count, and
// the cues fill the scene exactly. Also writes the WebVTT sidecar from the same cues.
import { FPS } from './camera.ts';

export const MAX_LINE_CHARACTERS = 42;
export const MAX_LINES_PER_CUE = 2;

// A cue's frames are [startFrame, endFrame) of the whole video once placed.
export interface Cue {
  lines: string[];
  wordCount: number;
  startFrame: number;
  endFrame: number;
}

// Cuts text into lines of at most 42 characters, breaking between words. A single
// word longer than a line (rare: a long URL) is split into line-sized pieces, so no
// line is ever too long.
export function wrapIntoLines(text: string): string[] {
  const words = splitWords(text).flatMap(splitOverlongWord);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line === '' ? word : `${line} ${word}`;
    if (candidate.length <= MAX_LINE_CHARACTERS) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== '') {
    lines.push(line);
  }
  return lines;
}

// Groups the lines of a scene's narration into cues of at most 2 lines. A sentence
// end at the end of a first line closes the cue early, so cues read as phrases.
export function cutIntoCueLines(text: string): string[][] {
  const lines = wrapIntoLines(text);
  const cues: string[][] = [];
  let open: string[] = [];
  for (const line of lines) {
    open.push(line);
    const cueIsFull = open.length === MAX_LINES_PER_CUE;
    const endsSentence = /[.!?]["')\]]?$/.test(line);
    if (cueIsFull || endsSentence) {
      cues.push(open);
      open = [];
    }
  }
  if (open.length > 0) {
    cues.push(open);
  }
  return cues;
}

// Places a scene's cues in its frames [sceneStartFrame, sceneStartFrame + frameCount).
// Boundaries are the rounded running share of words, so the cue frames always add
// up to the scene's frames. A cue that rounds to no frames is dropped.
export function placeCues(cueLines: string[][], sceneStartFrame: number, frameCount: number): Cue[] {
  const wordCounts = cueLines.map((lines) => splitWords(lines.join(' ')).length);
  const totalWords = wordCounts.reduce((sum, count) => sum + count, 0);
  if (totalWords === 0) {
    return [];
  }
  const cues: Cue[] = [];
  let wordsSoFar = 0;
  let previousBoundary = 0;
  cueLines.forEach((lines, index) => {
    const wordCount = wordCounts[index] ?? 0;
    wordsSoFar += wordCount;
    const boundary = Math.round((frameCount * wordsSoFar) / totalWords);
    if (boundary > previousBoundary) {
      cues.push({
        lines,
        wordCount,
        startFrame: sceneStartFrame + previousBoundary,
        endFrame: sceneStartFrame + boundary,
      });
    }
    previousBoundary = boundary;
  });
  return cues;
}

// The WebVTT file for the cues, times from frame numbers at 30 frames a second.
export function buildVtt(cues: Cue[]): string {
  const blocks = cues.map((cue, index) => {
    const timing = `${vttTime(cue.startFrame)} --> ${vttTime(cue.endFrame)}`;
    return `${index + 1}\n${timing}\n${cue.lines.join('\n')}`;
  });
  return `WEBVTT\n\n${blocks.join('\n\n')}\n`;
}

export function vttTime(frame: number): string {
  const totalMilliseconds = Math.round((frame * 1000) / FPS);
  const hours = Math.floor(totalMilliseconds / 3_600_000);
  const minutes = Math.floor(totalMilliseconds / 60_000) % 60;
  const seconds = Math.floor(totalMilliseconds / 1000) % 60;
  const milliseconds = totalMilliseconds % 1000;
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)}.${pad(milliseconds, 3)}`;
}

function splitWords(text: string): string[] {
  return text.split(/\s+/).filter((word) => word !== '');
}

function splitOverlongWord(word: string): string[] {
  const pieces: string[] = [];
  for (let start = 0; start < word.length; start += MAX_LINE_CHARACTERS) {
    pieces.push(word.slice(start, start + MAX_LINE_CHARACTERS));
  }
  return pieces;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}
