// What a person sees of the recorder in the slot of the teleprompter: the choice to record, the
// microphone with its level, the camera, and how it went with the last take (take-result.ts). This file builds
// and shows; record-takes.ts decides.
import { makeElement } from '../make-element.ts';
import { isBusy, isWithCamera, takeIsAtRisk } from './take-flow.ts';
import type { FlowState } from './take-flow.ts';
import { makeTakeResult } from './take-result.ts';
import type { TakeResultActions, TakeResultView } from './take-result.ts';
import { openButtonText, statusSentence } from './take-sentences.ts';
import { makeButton } from './teleprompter-controls.ts';
import type { Phase } from './teleprompter-types.ts';
import type { Device, DeviceChoice } from './voice-recorder.ts';

export interface PanelView extends TakeResultView {
  phase: Phase;
  // Why the scene on the screen cannot be recorded.
  whyNot: string | null;
  // The teleprompter closes as soon as the take is saved.
  isClosing: boolean;
}

export interface PanelActions extends TakeResultActions {
  practise(): void;
  // Opens the microphone, and the camera when it is wanted.
  record(withCamera: boolean): void;
  // Another one was chosen from its list. `record` follows.
  chooseDevice(device: Device, id: string): void;
}

export interface RecorderPanel {
  root: HTMLElement;
  show(view: PanelView): void;
  // `selectedId`: the one in use, or the one that could not be opened. It need not be among the choices.
  showDevices(device: Device, choices: DeviceChoice[], selectedId: string): void;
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

function makeDeviceList(name: string, onChoose: (id: string) => void): HTMLSelectElement {
  const list = makeElement('select');
  list.setAttribute('aria-label', name);
  list.addEventListener('change', () => onChoose(list.value));
  return list;
}

export function makeRecorderPanel(actions: PanelActions, focusTeleprompter: () => void): RecorderPanel {
  const root = makeElement('div', 'recorder');
  const practise = makeModeChoice('Practise', actions.practise);
  const recordVoice = makeModeChoice('Record my voice', () => actions.record(false));
  const recordFace = makeModeChoice('Record my voice and face', () => actions.record(true));
  const openAgain = () => actions.record(recordFace.input.checked);
  function chooseDevice(device: Device, id: string): void {
    actions.chooseDevice(device, id);
    openAgain();
  }
  const lists: Record<Device, HTMLSelectElement> = {
    microphone: makeDeviceList('Microphone', (id) => chooseDevice('microphone', id)),
    camera: makeDeviceList('Camera', (id) => chooseDevice('camera', id)),
  };
  const openButton = makeButton('');
  openButton.addEventListener('click', openAgain);
  // Turned off as a whole during a run, but not while the browser asks for the microphone: a person
  // who does not answer it can go back to practising.
  const choices = makeElement('fieldset', 'recorder-choices');
  const legend = makeElement('legend', '', 'What to do');
  choices.append(legend, practise.label, recordVoice.label, recordFace.label, lists.microphone, lists.camera, openButton);

  const status = makeElement('p', 'recorder-status');
  status.setAttribute('role', 'status');
  const timeLeft = makeElement('p', 'recorder-time');
  const meter = makeElement('meter');
  meter.setAttribute('aria-label', 'Sound level');
  const statusLine = makeElement('div', 'recorder-line');
  // It moves by itself: nobody knows how long the video of a take will take to make.
  const waiting = makeElement('progress');
  waiting.setAttribute('aria-label', 'Making the video of your take');
  statusLine.append(status, timeLeft, meter, waiting);
  const silence = makeElement('p', 'warning');
  silence.setAttribute('role', 'status');
  const result = makeTakeResult(actions);
  root.append(choices, statusLine, silence, result.root);

  // A list with one device leaves nothing to choose.
  function hasChoice(list: HTMLSelectElement): boolean {
    return list.options.length - list.querySelectorAll('option:disabled').length >= 2;
  }

  function showLists(state: FlowState): void {
    const isUsed: Record<Device, boolean> = { microphone: state.microphone.kind !== 'off', camera: isWithCamera(state) };
    lists.microphone.hidden = !isUsed.microphone || !hasChoice(lists.microphone);
    lists.camera.hidden = !isUsed.camera || !hasChoice(lists.camera);
  }

  function showMicrophone(state: FlowState, whyNot: string | null): void {
    const { microphone, take } = state;
    const withCamera = isWithCamera(state);
    const isOn = microphone.kind === 'on';
    practise.input.checked = microphone.kind === 'off';
    recordVoice.input.checked = microphone.kind !== 'off' && !withCamera;
    recordFace.input.checked = withCamera;
    openButton.hidden = microphone.kind !== 'failed' && microphone.kind !== 'released';
    openButton.textContent = openButtonText(withCamera);
    showLists(state);
    waiting.hidden = !(withCamera && take.kind === 'saving');
    // The level of a microphone that nobody listens to now would only distract from the waiting.
    meter.hidden = !isOn || !waiting.hidden;
    if (!isOn) {
      silence.hidden = true;
    }
    const isBetweenTakes = !takeIsAtRisk(state) && !isBusy(state);
    const isHeldBack = isBetweenTakes && (microphone.kind === 'failed' || (isOn && whyNot !== null));
    status.classList.toggle('is-recording', take.kind === 'recording');
    status.classList.toggle('warning', isHeldBack);
  }

  function show(view: PanelView): void {
    const { state, phase, whyNot, isClosing } = view;
    shownState = state;
    const hadFocus = root.contains(document.activeElement);
    const isInRun = phase !== 'ready' && phase !== 'ended';
    // The last take still needs something.
    const isOccupied = takeIsAtRisk(state) || isBusy(state);
    choices.disabled = isInRun || isOccupied;
    showMicrophone(state, whyNot);
    setText(status, statusSentence(state, phase, whyNot, isClosing));
    result.show(view);
    const focused = document.activeElement;
    const isLost = focused === document.body || focused?.closest('[hidden], fieldset:disabled') !== null;
    if (hadFocus && isLost) {
      // A control that is taken away takes the focus with it, and then no key works.
      focusTeleprompter();
    }
  }

  let shownState: FlowState | null = null;
  function showDevices(device: Device, choices: DeviceChoice[], selectedId: string): void {
    const options = choices.map(({ id, name }) => {
      const option = makeElement('option', '', name);
      option.value = id;
      return option;
    });
    if (!choices.some(({ id }) => id === selectedId)) {
      // The browser had the choice and does not say which one failed. With a device selected, nobody
      // could choose that one: a list tells only of changes.
      const prompt = makeElement('option', '', `Choose a ${device}`);
      prompt.value = selectedId;
      prompt.disabled = true;
      options.unshift(prompt);
    }
    lists[device].replaceChildren(...options);
    lists[device].value = selectedId;
    if (shownState !== null) {
      showLists(shownState);
    }
  }

  return {
    root,
    show,
    showDevices,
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
