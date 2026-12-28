// The buttons, the speed and the text size below the words of the teleprompter. This file only
// builds and shows them; teleprompter.ts decides what they do.
import { makeElement } from '../make-element.ts';
import { FASTEST_PACE, PACE_STEP, SLOWEST_PACE, secondsText } from './reading-pace.ts';
import { LARGEST_TEXT_SIZE } from './teleprompter-settings.ts';

const KEYS: [key: string, does: string][] = [
  ['Space', 'start, pause, go on'],
  ['↑ ↓', 'faster, slower'],
  ['← →', 'earlier, later scene'],
  ['Esc', 'close'],
];

export interface TeleprompterControls {
  root: HTMLElement;
  heading: HTMLElement;
  close: HTMLButtonElement;
  earlier: HTMLButtonElement;
  main: HTMLButtonElement;
  done: HTMLButtonElement;
  later: HTMLButtonElement;
  slider: HTMLInputElement;
  slower: HTMLButtonElement;
  faster: HTMLButtonElement;
  smaller: HTMLButtonElement;
  larger: HTMLButtonElement;
  goesOnByItself: HTMLInputElement;
  // Empty: a place for the controls and messages of a recorder.
  slot: HTMLElement;
  showClock(spokenMs: number, plannedSeconds: number | null): void;
  showSpeed(wordsPerMinute: number): void;
  showTextSize(size: number): void;
}

export function makeButton(text: string, label = ''): HTMLButtonElement {
  const button = makeElement('button', '', text);
  button.type = 'button';
  if (label !== '') {
    button.setAttribute('aria-label', label);
  }
  return button;
}

// Not `disabled`: a button that is turned off while it has the focus would lose it, and with it the
// keys. `onClick` leaves out the clicks on a button that is not available.
export function setAvailable(button: HTMLButtonElement, available: boolean): void {
  button.setAttribute('aria-disabled', String(!available));
}

export function onClick(button: HTMLButtonElement, action: () => void): void {
  button.addEventListener('click', () => {
    if (button.getAttribute('aria-disabled') !== 'true') {
      action();
    }
  });
}

function makeRow(className: string, ...children: HTMLElement[]): HTMLElement {
  const row = makeElement('div', `prompter-row ${className}`);
  row.append(...children);
  return row;
}

function makeKeyList(): HTMLElement {
  const list = makeElement('ul', 'prompter-keys');
  list.setAttribute('aria-label', 'Keys');
  for (const [key, does] of KEYS) {
    const item = makeElement('li');
    item.append(makeElement('kbd', '', key), ` ${does}`);
    list.append(item);
  }
  return list;
}

export function makeTeleprompterControls(): TeleprompterControls {
  const root = makeElement('div', 'prompter-controls');
  const heading = makeElement('h2');
  heading.id = 'prompter-heading';
  const clock = makeElement('p', 'prompter-clock');
  const close = makeButton('Close');

  const earlier = makeButton('← Earlier', 'Earlier scene');
  const main = makeButton('Start');
  main.className = 'primary prompter-main';
  const done = makeButton('Done');
  const later = makeButton('Later →', 'Later scene');

  const slider = makeElement('input');
  slider.type = 'range';
  slider.id = 'prompter-speed';
  slider.min = String(SLOWEST_PACE);
  slider.max = String(FASTEST_PACE);
  slider.step = String(PACE_STEP);
  const speedLabel = makeElement('label');
  speedLabel.htmlFor = slider.id;
  const speedText = makeElement('span');
  speedText.setAttribute('role', 'status');
  speedLabel.append(speedText);
  const slower = makeButton('−', 'Slower');
  const faster = makeButton('+', 'Faster');

  const smaller = makeButton('−', 'Smaller text');
  const larger = makeButton('+', 'Larger text');
  const sizeText = makeElement('span');
  sizeText.setAttribute('role', 'status');

  const goesOnByItself = makeElement('input');
  goesOnByItself.type = 'checkbox';
  const goesOnLabel = makeElement('label', 'prompter-choice');
  goesOnLabel.append(goesOnByItself, ' Go on to the next scene by itself');

  const slot = makeElement('div', 'prompter-slot');
  root.append(
    makeRow('prompter-title', heading, clock, close),
    makeRow('prompter-run', earlier, main, done, later),
    slot,
    makeRow('prompter-speed', speedLabel, slower, slider, faster),
    makeRow('prompter-size', sizeText, smaller, larger),
    makeRow('prompter-more', goesOnLabel),
    makeKeyList(),
  );

  return {
    root, heading, close, earlier, main, done, later, slider, slower, faster, smaller, larger, goesOnByItself, slot,
    showClock: (spokenMs, plannedSeconds) => {
      const planned = plannedSeconds === null ? 'no length in the plan' : `plan: ${secondsText(plannedSeconds)}`;
      const text = `${secondsText(spokenMs / 1000)} spoken, ${planned}`;
      if (clock.textContent !== text) {
        clock.textContent = text;
      }
    },
    showSpeed: (wordsPerMinute) => {
      slider.value = String(wordsPerMinute);
      slider.setAttribute('aria-valuetext', `${wordsPerMinute} words a minute`);
      // A screen reader reads the slider itself when it is moved, so the text need not be read too.
      speedText.setAttribute('aria-live', document.activeElement === slider ? 'off' : 'polite');
      speedText.textContent = `Speed: ${wordsPerMinute} words a minute`;
      setAvailable(slower, wordsPerMinute > SLOWEST_PACE);
      setAvailable(faster, wordsPerMinute < FASTEST_PACE);
    },
    showTextSize: (size) => {
      sizeText.textContent = `Text size: ${size} of ${LARGEST_TEXT_SIZE}`;
      setAvailable(smaller, size > 1);
      setAvailable(larger, size < LARGEST_TEXT_SIZE);
    },
  };
}
