// The box over the words: the countdown before a scene, and how long the person took after it.
import { makeElement } from '../make-element.ts';

export interface TeleprompterNotice {
  root: HTMLElement;
  // `earlierResult`: what to say of the scene before, when the teleprompter goes on by itself.
  showCountdown(sceneName: string, count: number, earlierResult: string): void;
  showResult(sceneName: string, result: string): void;
  hide(): void;
}

export function makeTeleprompterNotice(): TeleprompterNotice {
  const root = makeElement('div', 'prompter-notice');
  root.setAttribute('role', 'status');
  // Only what changes is read out, so not the name of the scene with every number.
  root.setAttribute('aria-atomic', 'false');
  const name = makeElement('p', 'prompter-notice-name');
  const count = makeElement('p', 'prompter-count');
  const result = makeElement('p', 'prompter-result');
  root.append(name, count, result);

  // Called for every frame of a countdown, so a text that is there already is left alone.
  function show(texts: [HTMLElement, string][]): void {
    for (const [element, text] of texts) {
      if (element.textContent !== text) {
        element.textContent = text;
      }
      element.hidden = text === '';
    }
    root.classList.toggle('is-empty', texts.every(([, text]) => text === ''));
  }

  const hide = () => show([[name, ''], [count, ''], [result, '']]);
  hide();
  return {
    root,
    showCountdown: (sceneName, number, earlierResult) => show([[name, sceneName], [count, String(number)], [result, earlierResult]]),
    showResult: (sceneName, text) => show([[name, sceneName], [count, ''], [result, text]]),
    hide,
  };
}
