// The scenes on the page, in the order of the plan. When the plan gets other scenes, a scene that is
// still there keeps its block, and the block a person is typing in is never taken off the page or
// moved: the browser would take the focus away, and the next letters would go nowhere.
import type { ScriptView } from '../script-types.ts';
import { findElement } from './make-element.ts';
import { makeSceneBlock } from './scene-block.ts';
import type { SceneActions, SceneBlock } from './scene-block.ts';
import type { RecordableScene } from './recording/take-saver.ts';
import type { TeleprompterScene } from './recording/teleprompter-types.ts';

export interface SceneList {
  show(view: ScriptView): void;
  // The scenes of the plan with text that is not saved.
  unsavedBlocks(): SceneBlock[];
  // Whether there is unsaved text in a scene that is gone but still being typed in.
  hasUnsavedGoneText(): boolean;
  // The scenes of the plan, with the words as they stand in the text boxes.
  toPractise(): TeleprompterScene[];
  // Null when the plan has no such scene.
  toRecord(sceneId: string): RecordableScene | null;
  // Whether a scene that is gone is still on the page, because a person is in its text box.
  hasGoneBlock(): boolean;
  // Hides every block but this one, and gives its name. Hidden blocks keep their text.
  showOnly(sceneId: string | null): string;
  // Whether this scene is the one that is not hidden.
  isShown(sceneId: string): boolean;
  focusTeleprompterButton(sceneId: string): void;
}

// Puts the blocks in this order without touching the one that has the focus.
function putInOrder(place: HTMLElement, blocks: SceneBlock[]): void {
  const roots = blocks.map((block) => block.root);
  const focusedIndex = roots.findIndex((root) => root.contains(document.activeElement));
  const fixedIndex = Math.max(focusedIndex, 0);
  const fixed = roots[fixedIndex];
  if (fixed === undefined) {
    return;
  }
  if (!place.contains(fixed)) {
    place.prepend(fixed);
  }
  // From the fixed block outwards. A block that is in its place already is left alone too, so that
  // its sound goes on playing.
  let below = fixed;
  for (const root of roots.slice(0, fixedIndex).reverse()) {
    if (below.previousElementSibling !== root) {
      below.before(root);
    }
    below = root;
  }
  let above = fixed;
  for (const root of roots.slice(fixedIndex + 1)) {
    if (above.nextElementSibling !== root) {
      above.after(root);
    }
    above = root;
  }
}

// Calls `next` when no finger or mouse button is down any more, and the click it made has been handled.
function afterPress(next: () => void): void {
  if (!isPointerDown) {
    setTimeout(next);
    return;
  }
  const onEnd = () => {
    window.removeEventListener('pointerup', onEnd, true);
    window.removeEventListener('pointercancel', onEnd, true);
    setTimeout(next);
  };
  window.addEventListener('pointerup', onEnd, true);
  window.addEventListener('pointercancel', onEnd, true);
}

let isPointerDown = false;
window.addEventListener('pointerdown', () => (isPointerDown = true), true);
window.addEventListener('pointerup', () => (isPointerDown = false), true);
window.addEventListener('pointercancel', () => (isPointerDown = false), true);

// `onChange` is called when there is more or less unsaved text. `keepText` gets the unsaved text of a
// scene that is gone, when its block leaves the page.
export function makeSceneList(
  onChange: () => void,
  keepText: (sceneName: string, text: string) => void,
  actions: SceneActions,
): SceneList {
  const place = findElement('scenes', HTMLElement);
  let blocks: SceneBlock[] = [];
  // A scene the plan no longer has, for as long as a person is in its text box.
  let goneBlock: SceneBlock | null = null;

  function remove(block: SceneBlock): void {
    block.root.remove();
    if (block.hasUnsavedText() && block.typedText() !== '') {
      keepText(`the earlier ${block.name().toLowerCase()}`, block.typedText());
    }
  }

  function keepUntilLeft(block: SceneBlock): void {
    goneBlock = block;
    const onLeave = () => {
      if (goneBlock === block && block.isBeingTypedIn()) {
        // Only the window lost the focus, or the person came straight back.
        return;
      }
      block.root.removeEventListener('focusout', onFocusOut);
      if (goneBlock === block) {
        goneBlock = null;
        remove(block);
        onChange();
      }
    };
    // Afterwards, when the browser knows where the focus went. The text then appears at the top of
    // the page and moves everything down, so a press on a card has to end first or it would miss.
    const onFocusOut = () => afterPress(onLeave);
    block.root.addEventListener('focusout', onFocusOut);
  }

  function show(view: ScriptView): void {
    const earlier = goneBlock === null ? blocks : [...blocks, goneBlock];
    const earlierById = new Map(earlier.map((block) => [block.id, block]));
    const orderOnPage = [...place.children];
    goneBlock = null;
    blocks = view.scenes.map((scene, index) => {
      const block = earlierById.get(scene.id);
      if (block === undefined) {
        return makeSceneBlock(scene, index + 1, view.wordsPerSecond, onChange, actions);
      }
      block.setNumber(index + 1);
      block.update(scene);
      return block;
    });
    for (const block of earlier.filter((candidate) => !blocks.includes(candidate))) {
      if (block.isBeingTypedIn()) {
        block.markGone();
        keepUntilLeft(block);
      } else {
        remove(block);
      }
    }
    putInOrder(place, withGoneBlock(orderOnPage));
  }

  // The gone block stays behind the block it stood behind.
  function withGoneBlock(orderOnPage: Element[]): SceneBlock[] {
    if (goneBlock === null) {
      return blocks;
    }
    const inFront = orderOnPage.slice(0, orderOnPage.indexOf(goneBlock.root));
    const index = blocks.findLastIndex((block) => inFront.includes(block.root)) + 1;
    return [...blocks.slice(0, index), goneBlock, ...blocks.slice(index)];
  }

  function showOnly(sceneId: string | null): string {
    const all = goneBlock === null ? blocks : [...blocks, goneBlock];
    all.forEach((block) => (block.root.hidden = block.id !== sceneId));
    return all.find((block) => block.id === sceneId)?.fullName() ?? '';
  }

  const blockOf = (sceneId: string) => blocks.find((block) => block.id === sceneId);

  return {
    show,
    showOnly,
    isShown: (sceneId) => blockOf(sceneId)?.root.hidden === false,
    focusTeleprompterButton: (sceneId) => blockOf(sceneId)?.focusTeleprompterButton(),
    hasGoneBlock: () => goneBlock !== null,
    unsavedBlocks: () => blocks.filter((block) => block.hasUnsavedText()),
    hasUnsavedGoneText: () => goneBlock !== null && goneBlock.hasUnsavedText(),
    toPractise: () => blocks.map((block) => block.toPractise()),
    toRecord: (sceneId) => blockOf(sceneId)?.toRecord() ?? null,
  };
}
