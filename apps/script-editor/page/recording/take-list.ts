// The takes of a scene, under its audio: listen to each, put one in use, or stop using any.
import type { SceneView, TakeView } from '../../script-types.ts';
import { makeElement } from '../make-element.ts';
import { faceSentence, useChoices } from './face-sentences.ts';
import type { UseChoice } from './face-sentences.ts';
import { makeTakePlayer, playableTake } from './take-player.ts';
import { makeButton } from './teleprompter-controls.ts';

export interface TakeActions {
  // `acceptOtherWords`: the person has pressed a button that says that the words are others.
  // `showFace` matters only for a take with a picture.
  useTake(sceneId: string, take: number, acceptOtherWords: boolean, showFace: boolean): void;
  stopUsingRecording(sceneId: string): void;
  // Why the faces chosen for the video cannot be used as they are, or null.
  faceProblem(): string | null;
}

// All that the list shows. The page builds it again only when something in here has changed.
export interface TakeListView {
  sceneId: string;
  takes: TakeView[];
  usesRecording: boolean;
  canRecord: boolean;
  isAudioOutdated: boolean;
  face: SceneView['face'];
  faceProblem: string | null;
}

export function takeListOf(scene: SceneView, faceProblem: string | null): TakeListView {
  const { id, takes, usesRecording, canRecord, audio, face } = scene;
  return { sceneId: id, takes, usesRecording, canRecord, isAudioOutdated: audio.state === 'outdated', face, faceProblem };
}

function describeTake(take: TakeView): string {
  const parts = [`Take ${take.number}`, `${take.seconds.toFixed(1)} s`];
  if (take.video !== null) {
    parts.push('with your face');
  }
  if (take.inUse) {
    parts.push('in use');
  }
  if (!take.forTheseWords) {
    parts.push('recorded for earlier words');
  }
  if (take.origin === 'added') {
    parts.push('a file from the voice folder');
  }
  return parts.join(', ');
}

function makeUseButton(view: TakeListView, take: TakeView, { text, showFace }: UseChoice, actions: TakeActions): HTMLButtonElement {
  const button = makeButton(text);
  // The text that is seen comes first, for a person who speaks to the computer.
  button.setAttribute('aria-label', `${text}: take ${take.number}`);
  button.addEventListener('click', () => actions.useTake(view.sceneId, take.number, !take.forTheseWords, showFace));
  return button;
}

function makeTake(view: TakeListView, take: TakeView, actions: TakeActions): HTMLElement {
  const item = makeElement('li');
  const description = makeElement('p', take.inUse ? 'take-in-use' : '', describeTake(take));
  const player = makeTakePlayer(playableTake(take));
  player.sound.addEventListener('error', () => {
    description.textContent = `${describeTake(take)}. This browser cannot play the file.`;
  });
  const buttons = makeElement('div', 'take-buttons');
  buttons.append(...useChoices(view, take).map((choice) => makeUseButton(view, take, choice, actions)));
  item.append(description, player.root, buttons);
  return item;
}

function makeStopButton(view: TakeListView, actions: TakeActions): HTMLButtonElement {
  const button = makeButton('Stop using my recording');
  button.addEventListener('click', () => actions.stopUsingRecording(view.sceneId));
  return button;
}

// `isOpen`: whether the list was unfolded before it was built again.
export function makeTakeList(view: TakeListView, isOpen: boolean, actions: TakeActions): HTMLElement {
  const part = makeElement('div', 'take-part');
  const aboutFace = faceSentence(view, view.faceProblem);
  if (aboutFace !== null) {
    part.append(makeElement('p', '', aboutFace));
  }
  if (view.usesRecording) {
    part.append(makeStopButton(view, actions));
  }
  if (view.takes.length === 0) {
    return part;
  }
  const list = makeElement('ul', 'takes');
  list.append(...view.takes.map((take) => makeTake(view, take, actions)));
  if (view.takes.length === 1) {
    part.append(list);
    return part;
  }
  const folded = makeElement('details', 'take-list');
  folded.open = isOpen;
  folded.append(makeElement('summary', '', `${view.takes.length} takes`), list);
  part.append(folded);
  return part;
}
