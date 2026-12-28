// What a person sees of the recorder in the slot of the teleprompter: the choice to record, the
// microphone with its level, and how it went with the last take (take-result.ts). This file builds
// and shows; record-takes.ts decides.
import { makeElement } from '../make-element.ts';
import { isBusy, takeIsAtRisk } from './take-flow.ts';
import type { FlowState } from './take-flow.ts';
import { makeTakeResult } from './take-result.ts';
import type { TakeResultActions, TakeResultView } from './take-result.ts';
import { statusSentence } from './take-sentences.ts';
import { makeButton } from './teleprompter-controls.ts';
import type { Phase } from './teleprompter-types.ts';
import type { MicrophoneChoice } from './voice-recorder.ts';

export interface PanelView extends TakeResultView {
  phase: Phase;
  // Why the scene on the screen cannot be recorded.
  whyNot: string | null;
}

export interface PanelActions extends TakeResultActions {
  practise(): void;
  // Opens the microphone that is chosen in the list.
  record(): void;
}

export interface RecorderPanel {
  root: HTMLElement;
  show(view: PanelView): void;
  showMicrophones(microphones: MicrophoneChoice[], usedId: string): void;
  // Empty while there is none to choose from.
  chosenMicrophone(): string;
  showLevel(level: number, isSilent: boolean): void;
  // Brings what the person has to see or press into view.
  callAttention(): void;
  // Null: there is time enough.
  showSecondsLeft(seconds: number | null): void;
}

const NO_SOUND = 'No sound arrives. Say something: the bar should move. If it does not, look whether the microphone is switched on, or choose another.';
// The quietest sound the bar shows. The ear hears in decibels, so the bar shows those.
const LOWEST_DECIBELS = -50;

function setText(element: HTMLElement, text: string): void {
  // Left alone when it is there already, so that a screen reader does not say it again.
  if (element.textContent !== text) {
    element.textContent = text;
  }
  element.hidden = text === '';
}

function makeModeChoice(text: string, onChoose: () => void): { label: HTMLElement; input: HTMLInputElement } {
  const input = makeElement('input');
  input.type = 'radio';
  input.name = 'teleprompter-mode';
  input.addEventListener('change', onChoose);
  const label = makeElement('label', 'prompter-choice');
  label.append(input, ` ${text}`);
  return { label, input };
}

export function makeRecorderPanel(actions: PanelActions, focusTeleprompter: () => void): RecorderPanel {
  const root = makeElement('div', 'recorder');
  const practise = makeModeChoice('Practise', actions.practise);
  const record = makeModeChoice('Record my voice', actions.record);
  const list = makeElement('select');
  list.setAttribute('aria-label', 'Microphone');
  list.addEventListener('change', actions.record);
  const openButton = makeButton('Open the microphone');
  openButton.addEventListener('click', actions.record);
  // Turned off as a whole during a run, but not while the browser asks for the microphone: a person
  // who does not answer it can go back to practising.
  const choices = makeElement('fieldset', 'recorder-choices');
  const legend = makeElement('legend', '', 'What to do');
  choices.append(legend, practise.label, record.label, list, openButton);

  const status = makeElement('p', 'recorder-status');
  status.setAttribute('role', 'status');
  const timeLeft = makeElement('p', 'recorder-time');
  const meter = makeElement('meter');
  meter.setAttribute('aria-label', 'Sound level');
  const statusLine = makeElement('div', 'recorder-line');
  statusLine.append(status, timeLeft, meter);
  const silence = makeElement('p', 'warning');
  silence.setAttribute('role', 'status');
  const result = makeTakeResult(actions);
  root.append(choices, statusLine, silence, result.root);

  function showMicrophone({ microphone, take }: FlowState, whyNot: string | null): void {
    const isOn = microphone.kind === 'on';
    practise.input.checked = microphone.kind === 'off';
    record.input.checked = microphone.kind !== 'off';
    openButton.hidden = microphone.kind !== 'failed';
    list.hidden = microphone.kind === 'off' || list.options.length < 2;
    meter.hidden = !isOn;
    if (!isOn) {
      silence.hidden = true;
    }
    const isBetweenTakes = !takeIsAtRisk({ microphone, take }) && !isBusy({ microphone, take });
    const isHeldBack = isBetweenTakes && (microphone.kind === 'failed' || (isOn && whyNot !== null));
    status.classList.toggle('is-recording', take.kind === 'recording');
    status.classList.toggle('warning', isHeldBack);
  }

  function show(view: PanelView): void {
    const { state, phase, whyNot } = view;
    const hadFocus = root.contains(document.activeElement);
    const isInRun = phase !== 'ready' && phase !== 'ended';
    // The last take still needs something.
    const isOccupied = takeIsAtRisk(state) || isBusy(state);
    choices.disabled = isInRun || isOccupied;
    showMicrophone(state, whyNot);
    setText(status, statusSentence(state, phase, whyNot));
    result.show(view);
    const focused = document.activeElement;
    const isLost = focused === document.body || focused?.closest('[hidden], fieldset:disabled') !== null;
    if (hadFocus && isLost) {
      // A control that is taken away takes the focus with it, and then no key works.
      focusTeleprompter();
    }
  }

  function showMicrophones(microphones: MicrophoneChoice[], usedId: string): void {
    const options = microphones.map(({ id, name }) => {
      const option = makeElement('option', '', name);
      option.value = id;
      return option;
    });
    list.replaceChildren(...options);
    list.value = usedId;
    list.hidden = options.length < 2;
  }

  return {
    root,
    show,
    showMicrophones,
    chosenMicrophone: () => list.value,
    showLevel: (level, isSilent) => {
      const decibels = 20 * Math.log10(Math.max(level, 0.000_01));
      meter.value = Math.max(0, 1 - decibels / LOWEST_DECIBELS);
      setText(silence, isSilent ? NO_SOUND : '');
    },
    callAttention: () => {
      root.scrollIntoView({ block: 'nearest' });
      result.root.querySelector<HTMLButtonElement>('button.primary')?.focus();
    },
    showSecondsLeft: (seconds) => setText(timeLeft, seconds === null ? '' : `${seconds} s left`),
  };
}
