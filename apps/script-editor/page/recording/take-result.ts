// How it went with the last take: saved, not saved, or nothing kept, and what the person can do now.
import { makeElement, showLines } from '../make-element.ts';
import { isWithCamera } from './take-flow.ts';
import type { FlowState, Problem } from './take-flow.ts';
import { makeTakePlayer } from './take-player.ts';
import { takeSentence } from './take-sentences.ts';
import { makeButton } from './teleprompter-controls.ts';

export interface TakeResultView {
  state: FlowState;
  // Of the scene on the screen.
  sceneId: string;
  hasNext: boolean;
}

export interface TakeResultActions {
  tryAgain(): void;
  download(): void;
  throwAway(): void;
  useSaved(): void;
  recordAgain(): void;
  goToNext(): void;
}

export interface TakeResult {
  root: HTMLElement;
  show(view: TakeResultView): void;
}

// The second press of a double click must not throw the recording away.
const HOLD_THROW_AWAY_MS = 800;

function makeRow(...buttons: HTMLButtonElement[]): HTMLElement {
  const row = makeElement('div', 'recorder-buttons');
  row.append(...buttons);
  return row;
}

function makeActionButton(text: string, action: () => void): HTMLButtonElement {
  const button = makeButton(text);
  button.addEventListener('click', action);
  return button;
}

// "Throw it away", which only asks, and the two answers to it.
function makeThrowAwayRows(actions: TakeResultActions, otherButtons: HTMLButtonElement[]): HTMLElement[] {
  let askedAt = 0;
  const ask = makeActionButton('Throw it away', () => {
    askedAt = performance.now();
    firstRow.hidden = true;
    secondRow.hidden = false;
    keep.focus();
  });
  const keep = makeActionButton('Keep it', () => {
    secondRow.hidden = true;
    firstRow.hidden = false;
    ask.focus();
  });
  const confirm = makeActionButton('Yes, throw the recording away', () => {
    if (performance.now() - askedAt >= HOLD_THROW_AWAY_MS) {
      actions.throwAway();
    }
  });
  const firstRow = makeRow(...otherButtons, ask);
  const secondRow = makeRow(keep, confirm);
  secondRow.hidden = true;
  return [firstRow, secondRow];
}

export function makeTakeResult(actions: TakeResultActions): TakeResult {
  const root = makeElement('div', 'recorder-result');
  // It stays on the page, because a screen reader says only what changes in a place that it knows.
  const message = makeElement('p');
  message.setAttribute('role', 'status');
  const rest = makeElement('div');
  root.append(message, rest);

  // An ordinary sentence, or a warning. An empty one takes no place.
  function say(sentence: string, isWarning: boolean): void {
    message.textContent = sentence;
    message.className = isWarning ? 'warning' : '';
    message.hidden = sentence === '';
  }

  function showUnsaved({ lines, remedy }: Problem): void {
    say('The recording is not saved yet. It is only on this page.', true);
    const reasons = makeElement('ul');
    showLines(reasons, lines);
    const tryAgain = makeActionButton(remedy === 'load_plan' ? 'Load the current plan and try again' : 'Try again', actions.tryAgain);
    const download = makeActionButton('Download the recording', actions.download);
    const buttons = remedy === 'only_download' ? [download] : [tryAgain, download];
    rest.replaceChildren(reasons, ...makeThrowAwayRows(actions, buttons));
    const [best] = buttons;
    best?.classList.add('primary');
    best?.focus();
    root.scrollIntoView({ block: 'nearest' });
  }

  function showSaved(view: TakeResultView, take: Extract<FlowState['take'], { kind: 'saved' }>): void {
    const { saved, use, problem } = take;
    const isThisScene = saved.sceneId === view.sceneId;
    const sentence = takeSentence(take);
    const isAsWanted = use === 'used' && saved.face !== 'not_shown';
    say(isThisScene ? sentence : `${saved.sceneName}: ${sentence}`, !isAsWanted);
    const reasons = makeElement('ul');
    showLines(reasons, [...(problem?.lines ?? []), ...saved.notes]);
    reasons.hidden = reasons.children.length === 0;
    rest.replaceChildren(reasons);
    if (!isThisScene) {
      return;
    }
    if (saved.url !== null) {
      const { elements } = makeTakePlayer({ number: saved.number, url: saved.url, videoUrl: saved.videoUrl });
      rest.append(...elements);
    }
    const useIt = makeActionButton('Use this take', actions.useSaved);
    useIt.hidden = use === 'used' || !saved.isForTheseWords;
    const next = makeActionButton('Next scene', actions.goToNext);
    next.hidden = !view.hasNext;
    rest.append(makeRow(useIt, makeActionButton('Record again', actions.recordAgain), next));
  }

  // The same thing is not built twice: a player would stop, and a question would be asked anew.
  let shown = '';
  function show(view: TakeResultView): void {
    const { take } = view.state;
    const now = JSON.stringify([take, view.sceneId, view.hasNext]);
    if (now === shown) {
      return;
    }
    shown = now;
    if (take.kind === 'unsaved') {
      showUnsaved(take.problem);
    } else if (take.kind === 'saved') {
      showSaved(view, take);
    } else {
      const isSlowSave = take.kind === 'saving' && take.isSlow;
      const withCamera = isWithCamera(view.state);
      // The video of a take always takes a while to make, so this is no reason to warn.
      say(takeSentence(take, withCamera), !(isSlowSave && withCamera));
      rest.replaceChildren(...(isSlowSave ? [makeRow(makeActionButton('Download the recording', actions.download))] : []));
    }
  }

  return { root, show };
}
