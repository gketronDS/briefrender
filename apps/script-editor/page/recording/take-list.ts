// The takes of a scene, under its audio: listen to each, put one in use, or stop using any.
import type { SceneView, TakeView } from '../../script-types.ts';
import { makeElement } from '../make-element.ts';
import { makeButton } from './teleprompter-controls.ts';

export interface TakeActions {
  // `acceptOtherWords`: the person has pressed a button that says that the words are others.
  useTake(sceneId: string, take: number, acceptOtherWords: boolean): void;
  stopUsingRecording(sceneId: string): void;
}

// All that the list shows. The page builds it again only when something in here has changed.
export interface TakeListView {
  sceneId: string;
  takes: TakeView[];
  usesRecording: boolean;
  canRecord: boolean;
  isAudioOutdated: boolean;
}

export function takeListOf(scene: SceneView): TakeListView {
  const { id, takes, usesRecording, canRecord, audio } = scene;
  return { sceneId: id, takes, usesRecording, canRecord, isAudioOutdated: audio.state === 'outdated' };
}

function describeTake(take: TakeView): string {
  const parts = [`Take ${take.number}`, `${take.seconds.toFixed(1)} s`];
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

function makeUseButton(view: TakeListView, take: TakeView, actions: TakeActions): HTMLButtonElement {
  const button = makeButton(take.forTheseWords ? 'Use this take' : 'Use this take although the words have changed');
  // The text that is seen comes first, for a person who speaks to the computer.
  button.setAttribute('aria-label', `${button.textContent}: take ${take.number}`);
  button.addEventListener('click', () => actions.useTake(view.sceneId, take.number, !take.forTheseWords));
  return button;
}

function makeTake(view: TakeListView, take: TakeView, actions: TakeActions): HTMLElement {
  const item = makeElement('li');
  const description = makeElement('p', take.inUse ? 'take-in-use' : '', describeTake(take));
  const player = makeElement('audio');
  player.controls = true;
  player.preload = 'none';
  player.setAttribute('aria-label', `Take ${take.number}`);
  player.addEventListener('error', () => {
    description.textContent = `${describeTake(take)}. This browser cannot play the file.`;
  });
  player.src = take.url;
  item.append(description, player);
  // A take in use that was made for earlier words can be used again: for the words as they are now.
  const isUsedAlready = take.inUse && !view.isAudioOutdated;
  if (view.canRecord && !isUsedAlready) {
    item.append(makeUseButton(view, take, actions));
  }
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
