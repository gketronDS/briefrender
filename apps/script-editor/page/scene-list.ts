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
    // Afterwards, when the browser knows where the focus went.
    const onFocusOut = () => void setTimeout(onLeave);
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

  return {
    show,
    unsavedBlocks: () => blocks.filter((block) => block.hasUnsavedText()),
    hasUnsavedGoneText: () => goneBlock !== null && goneBlock.hasUnsavedText(),
    toPractise: () => blocks.map((block) => block.toPractise()),
    toRecord: (sceneId) => blocks.find((block) => block.id === sceneId)?.toRecord() ?? null,
  };
}
