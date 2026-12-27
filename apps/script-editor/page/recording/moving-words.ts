// The large words of the teleprompter in an ordinary scroll area. Moving the words is scrolling, so
// a wheel, a finger and the Page Down key work without any code. This file puts a position in words
// at the reading line, and notices when the person has moved the words.
import { makeElement } from '../make-element.ts';
import { lineStartAt, offsetAt, positionAt, stopsOfWords } from './reading-lines.ts';
import type { ReadingStop, WordBox } from './reading-lines.ts';
import { wordsOf } from './reading-pace.ts';

// Where the person has put the words.
export interface HandPlace {
  position: number;
  // False while a hand only rests on the words.
  hasMoved: boolean;
}

export interface MovingWords {
  root: HTMLElement;
  // Shows another text from its first word. Gives the number of its words.
  show(text: string, label: string): number;
  moveTo(position: number): void;
  // Null when nobody has touched the words since the last call. As long as a hand is on them it is
  // their place, so that they do not slip away under it.
  placeByHand(now: number): HandPlace | null;
  // After a change of the text size: the same words stay at the reading line.
  measureAgain(): void;
}

// A wheel turns in steps and a flick runs on. Between two such movements the words wait this long.
const HAND_PAUSE_MS = 200;
// The browser rounds a scroll position; less than this is not a hand.
const SMALLEST_MOVE_PX = 0.5;

const lessMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// Each word as the browser has laid it out, measured from the top of `content`.
function measureWords(content: HTMLElement): WordBox[] {
  const textNode = content.firstChild;
  if (textNode === null) {
    return [];
  }
  const { top: contentTop } = content.getBoundingClientRect();
  const range = document.createRange();
  const boxes: WordBox[] = [];
  for (const { start, end } of wordsOf(content.textContent)) {
    range.setStart(textNode, start);
    range.setEnd(textNode, end);
    const lines = [...range.getClientRects()].map(({ top, bottom }) => ({ top: top - contentTop, bottom: bottom - contentTop }));
    const firstLine = lines[0];
    const lastLine = lines.at(-1);
    // Some characters take no place at all. The word then counts as part of the one before.
    const box = firstLine === undefined || lastLine === undefined ? boxes.at(-1) : { firstLine, lastLine };
    boxes.push(box ?? { firstLine: { top: 0, bottom: 0 }, lastLine: { top: 0, bottom: 0 } });
  }
  return boxes;
}

export function makeMovingWords(): MovingWords {
  const root = makeElement('div', 'prompter-words');
  const scroller = makeElement('div', 'prompter-scroller');
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  const content = makeElement('p', 'prompter-text');
  // Each paragraph runs in the direction of its own letters.
  content.dir = 'auto';
  // A sign on both sides, so that the reading line is marked by a shape and not only by its colour.
  // U+FE0E asks for the plain sign: phones would show an emoji.
  const readingLine = makeElement('div', 'prompter-reading-line');
  readingLine.setAttribute('aria-hidden', 'true');
  readingLine.append(makeElement('span', '', '▶\uFE0E'), makeElement('span', '', '◀\uFE0E'));
  scroller.append(content);
  root.append(readingLine, scroller);

  let stops: ReadingStop[] = [];
  let shownPosition = 0;
  // Where moveTo has left the scroll area. Any other place is the person's doing.
  let ownScrollTop = 0;
  let measuredWidth = 0;
  let measuredHeight = 0;
  let isHeld = false;
  let handUntil = 0;

  function readingLineOffset(): number {
    const { top, height } = readingLine.getBoundingClientRect();
    // From the top of the text to the reading line, at the current scroll position.
    return top + height / 2 - content.getBoundingClientRect().top;
  }

  function moveTo(position: number): void {
    shownPosition = position;
    const shown = lessMotion.matches ? lineStartAt(stops, position) : position;
    scroller.scrollTop += offsetAt(stops, shown) - readingLineOffset();
    ownScrollTop = scroller.scrollTop;
  }

  function measureAgain(): void {
    measuredWidth = scroller.clientWidth;
    measuredHeight = scroller.clientHeight;
    stops = stopsOfWords(measureWords(content));
    moveTo(shownPosition);
  }

  function placeByHand(now: number): HandPlace | null {
    // Another window size breaks the lines elsewhere, and can move the scroll position by itself.
    if (scroller.clientWidth !== measuredWidth || scroller.clientHeight !== measuredHeight) {
      measureAgain();
      return null;
    }
    const hasMoved = Math.abs(scroller.scrollTop - ownScrollTop) >= SMALLEST_MOVE_PX;
    if (hasMoved) {
      ownScrollTop = scroller.scrollTop;
      handUntil = now + HAND_PAUSE_MS;
      shownPosition = positionAt(stops, readingLineOffset());
    }
    return isHeld || now < handUntil ? { position: shownPosition, hasMoved } : null;
  }

  function listenToHand(): void {
    scroller.addEventListener('wheel', () => (handUntil = performance.now() + HAND_PAUSE_MS), { passive: true });
    scroller.addEventListener('touchstart', () => (isHeld = true), { passive: true });
    for (const name of ['touchend', 'touchcancel'] as const) {
      scroller.addEventListener(name, (event) => (isHeld = event.touches.length > 0));
    }
    // A finger drags a scroll area by itself; a mouse does not.
    let lastMouseY = 0;
    content.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button === 0) {
        content.setPointerCapture(event.pointerId);
        lastMouseY = event.clientY;
        isHeld = true;
      }
    });
    content.addEventListener('pointermove', (event) => {
      if (content.hasPointerCapture(event.pointerId) && event.pointerType === 'mouse') {
        scroller.scrollTop -= event.clientY - lastMouseY;
        lastMouseY = event.clientY;
      }
    });
    content.addEventListener('lostpointercapture', (event) => {
      // The browser ends the capture of a finger as soon as it scrolls, while the finger is still down.
      if (event.pointerType === 'mouse') {
        isHeld = false;
      }
    });
  }

  listenToHand();
  return {
    root,
    show: (text, label) => {
      content.textContent = text;
      scroller.setAttribute('aria-label', label);
      shownPosition = 0;
      isHeld = false;
      handUntil = 0;
      measureAgain();
      return wordsOf(text).length;
    },
    moveTo,
    placeByHand,
    measureAgain,
  };
}
