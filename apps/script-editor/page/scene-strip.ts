// The strip "Scenes": one card for each scene of the plan. It only shows what it is told; which
// scene is selected is decided in scene-selection.ts.
import type { SceneView } from '../script-types.ts';
import { findElement, makeElement } from './make-element.ts';
import { clockText, startTimes } from './scene-times.ts';

export interface StripState {
  scenes: SceneView[];
  selectedId: string | null;
  // The scene in the picture, when it is not the selected one.
  otherShownId: string | null;
  unsavedIds: string[];
  // Of those, the scenes whose words in the plan were changed by something else meanwhile.
  changedElsewhereIds: string[];
}

export interface SceneStrip {
  show(state: StripState): void;
}

interface SceneCard {
  item: HTMLElement;
  show(scene: SceneView, startsAt: number, state: StripState): void;
}

function makeSceneCard(sceneNumber: number, onPress: (sceneId: string) => void): SceneCard {
  const button = makeElement('button', 'scene-card');
  button.type = 'button';
  const title = makeElement('span', 'scene-card-title');
  const start = makeElement('span', 'scene-card-start');
  const onScreen = makeElement('span', 'scene-card-shown', 'On screen');
  const unsaved = makeElement('span', 'tag warn', 'Not saved');
  // The spaces keep the parts apart in the name that a screen reader says.
  button.append(makeElement('span', 'scene-card-number', String(sceneNumber)), ' ', title, ' ', start, ' ', onScreen, ' ', unsaved);
  const item = makeElement('li');
  item.append(button);

  let sceneId = '';
  button.addEventListener('click', () => onPress(sceneId));

  function show(scene: SceneView, startsAt: number, state: StripState): void {
    sceneId = scene.id;
    title.textContent = scene.title ?? `Scene ${sceneNumber}`;
    start.textContent = clockText(startsAt);
    onScreen.hidden = scene.id !== state.otherShownId;
    button.classList.toggle('is-shown', !onScreen.hidden);
    unsaved.hidden = !state.unsavedIds.includes(scene.id);
    unsaved.textContent = state.changedElsewhereIds.includes(scene.id) ? 'Changed elsewhere' : 'Not saved';
    if (scene.id === state.selectedId) {
      button.setAttribute('aria-current', 'true');
    } else {
      button.removeAttribute('aria-current');
    }
  }
  return { item, show };
}

// Sideways inside the strip only: scrollIntoView could move the page as well.
function scrollToCard(list: HTMLElement, item: HTMLElement): void {
  const isCutOff = item.offsetLeft < list.scrollLeft || item.offsetLeft + item.offsetWidth > list.scrollLeft + list.clientWidth;
  if (isCutOff) {
    list.scrollLeft = item.offsetLeft;
  }
}

export function makeSceneStrip(onPress: (sceneId: string) => void): SceneStrip {
  const list = findElement('scene-cards', HTMLElement);
  const total = findElement('total-time', HTMLElement);
  // The card at each place shows whatever scene is there now. So no card is ever moved on the page,
  // and the one with the focus keeps it when the plan changes.
  const cards: SceneCard[] = [];
  let scrolledToId: string | null = null;

  function show(state: StripState): void {
    const { scenes, selectedId } = state;
    while (cards.length < scenes.length) {
      const card = makeSceneCard(cards.length + 1, onPress);
      cards.push(card);
      list.append(card.item);
    }
    cards.splice(scenes.length).forEach((card) => card.item.remove());
    const starts = startTimes(scenes);
    scenes.forEach((scene, index) => cards[index]?.show(scene, starts[index] ?? 0, state));
    const totalSeconds = scenes.reduce((sum, scene) => sum + (scene.length?.seconds ?? 0), 0);
    // Rounded as the player rounds the length of the video.
    total.textContent = clockText(Math.round(totalSeconds));

    const selectedCard = cards[scenes.findIndex((scene) => scene.id === selectedId)];
    // Only for another scene, and not under someone's pointer or focus: a person may be looking
    // further along the strip, and a press would hit another card.
    if (selectedCard !== undefined && selectedId !== scrolledToId) {
      if (!list.matches(':hover, :focus-within')) {
        scrollToCard(list, selectedCard.item);
      }
      scrolledToId = selectedId;
    }
  }
  return { show };
}
