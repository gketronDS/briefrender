// The steps of a video that is being made. Every text goes in as text, never as HTML.
import { makeElement } from '../../script-editor/page/make-element.ts';
import { stepLines } from './new-video-words.ts';
import type { ShownMaking, StepLine, StepState } from './new-video-words.ts';

const MARKS: Record<StepState, string> = { done: '✓', now: '…', waiting: '·', failed: '✕' };

function makeStep(line: StepLine): HTMLElement {
  const item = makeElement('li', `is-${line.state}`);
  const mark = makeElement('span', 'mark', MARKS[line.state]);
  // The words beside it say the same.
  mark.setAttribute('aria-hidden', 'true');
  item.append(mark, makeElement('span', '', line.text));
  item.append(...line.details.map((detail) => makeElement('p', 'quiet', detail)));
  return item;
}

export function showSteps(list: HTMLElement, making: ShownMaking): void {
  list.replaceChildren(...stepLines(making).map(makeStep));
}

export function makeLink(text: string, address: string, isPrimary = false): HTMLAnchorElement {
  const link = makeElement('a', isPrimary ? 'button primary' : 'button', text);
  link.href = address;
  return link;
}

export function makeButton(text: string, onPress: () => void, isPrimary = false): HTMLButtonElement {
  const button = makeElement('button', isPrimary ? 'button primary' : 'button', text);
  button.type = 'button';
  button.addEventListener('click', onPress);
  return button;
}
