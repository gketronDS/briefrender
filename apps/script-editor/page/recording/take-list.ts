// The takes of a scene in its Audio part: listen to each, put one in use, or stop using any.
import type { SceneView, TakeView } from '../../script-types.ts';
import { makeElement } from '../make-element.ts';
import { makeButton } from './teleprompter-controls.ts';

export interface TakeActions {
  // `acceptOtherWords`: the person has pressed a button that says that the words are others.
  useTake(sceneId: string, take: number, acceptOtherWords: boolean): void;
  stopUsingRecording(sceneId: string): void;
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

function makeUseButton(scene: SceneView, take: TakeView, actions: TakeActions): HTMLButtonElement {
  const button = makeButton(take.forTheseWords ? 'Use this take' : 'Use this take although the words have changed');
  // The text that is seen comes first, for a person who speaks to the computer.
  button.setAttribute('aria-label', `${button.textContent}: take ${take.number}`);
  button.addEventListener('click', () => actions.useTake(scene.id, take.number, !take.forTheseWords));
  return button;
}

function makeTake(scene: SceneView, take: TakeView, actions: TakeActions): HTMLElement {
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
  const isUsedAlready = take.inUse && scene.audio.state !== 'outdated';
  if (scene.canRecord && !isUsedAlready) {
    item.append(makeUseButton(scene, take, actions));
  }
  return item;
}

function makeStopButton(scene: SceneView, actions: TakeActions): HTMLButtonElement {
  const button = makeButton('Stop using my recording');
  button.addEventListener('click', () => actions.stopUsingRecording(scene.id));
  return button;
}

// `isOpen`: whether the list was unfolded before the page was built again.
export function makeTakeList(scene: SceneView, isOpen: boolean, actions: TakeActions): HTMLElement[] {
  const parts: HTMLElement[] = [];
  if (scene.usesRecording) {
    parts.push(makeStopButton(scene, actions));
  }
  if (scene.takes.length === 0) {
    return parts;
  }
  const list = makeElement('ul', 'takes');
  list.append(...scene.takes.map((take) => makeTake(scene, take, actions)));
  if (scene.takes.length === 1) {
    return [...parts, list];
  }
  const folded = makeElement('details', 'take-list');
  folded.open = isOpen;
  folded.append(makeElement('summary', '', `${scene.takes.length} takes`), list);
  return [...parts, folded];
}
