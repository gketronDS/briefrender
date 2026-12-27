// The takes of a scene in its Audio part: listen to each, put one in use, or stop using any.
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

function makeUseButton(scene: SceneView, take: TakeView, { text, showFace }: UseChoice, actions: TakeActions): HTMLButtonElement {
  const button = makeButton(text);
  // The text that is seen comes first, for a person who speaks to the computer.
  button.setAttribute('aria-label', `${text}: take ${take.number}`);
  button.addEventListener('click', () => actions.useTake(scene.id, take.number, !take.forTheseWords, showFace));
  return button;
}

function makeTake(scene: SceneView, take: TakeView, actions: TakeActions): HTMLElement {
  const item = makeElement('li');
  const description = makeElement('p', take.inUse ? 'take-in-use' : '', describeTake(take));
  const player = makeTakePlayer(playableTake(take));
  player.sound.addEventListener('error', () => {
    description.textContent = `${describeTake(take)}. This browser cannot play the file.`;
  });
  const buttons = makeElement('div', 'take-buttons');
  buttons.append(...useChoices(scene, take).map((choice) => makeUseButton(scene, take, choice, actions)));
  item.append(description, ...player.elements, buttons);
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
  const aboutFace = faceSentence(scene, actions.faceProblem());
  if (aboutFace !== null) {
    parts.push(makeElement('p', '', aboutFace));
  }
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
