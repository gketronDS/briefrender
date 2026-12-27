// Text a person typed for a scene that the plan no longer has. It cannot be saved, and it exists
// nowhere else, so it stays at the top of the page and counts as unsaved until the person removes it.
import { findElement, makeElement } from './make-element.ts';

export interface LeftoverText {
  add(sceneName: string, text: string): void;
  count(): number;
}

function makeButton(text: string): HTMLButtonElement {
  const button = makeElement('button', '', text);
  button.type = 'button';
  return button;
}

async function copyText(box: HTMLTextAreaElement, result: HTMLElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(box.value);
    result.textContent = 'Copied.';
  } catch {
    // The browser does not allow it, so the person copies the selected text.
    box.focus();
    box.select();
    result.textContent = 'This browser did not let the page copy. The text is selected: copy it yourself.';
  }
}

export function makeLeftoverText(onRemove: () => void): LeftoverText {
  const section = findElement('leftovers', HTMLElement);
  const list = findElement('leftover-list', HTMLElement);
  const count = () => list.childElementCount;

  function add(sceneName: string, text: string): void {
    const item = makeElement('div', 'leftover');
    const label = makeElement('label', '', `Your words for ${sceneName}`);
    const box = makeElement('textarea');
    // Read only, because nothing typed here could be saved.
    box.readOnly = true;
    box.value = text;
    label.append(box);
    const copyButton = makeButton('Copy');
    const removeButton = makeButton('Remove from this page');
    const result = makeElement('p', 'quiet');
    result.setAttribute('role', 'status');
    const buttons = makeElement('div', 'actions');
    buttons.append(copyButton, removeButton);
    item.append(label, buttons, result);

    copyButton.addEventListener('click', () => void copyText(box, result));
    removeButton.addEventListener('click', () => {
      if (!window.confirm('Remove this text? It is not saved anywhere else.')) {
        return;
      }
      item.remove();
      section.hidden = count() === 0;
      onRemove();
    });
    list.append(item);
    section.hidden = false;
  }

  return { add, count };
}
