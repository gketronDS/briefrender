// "Your face in the video": one corner and one size for all scenes. This file builds and shows;
// main.ts saves.
import type { ScriptView } from '../../script-types.ts';
import { findElement, makeElement } from '../make-element.ts';
import { choiceAfterUpdate, CORNER_NAMES, hasFaceTake, isSameLook, SIZE_NAMES } from './face-look.ts';
import type { FaceLook } from './face-look.ts';

export interface FaceSetting {
  update(view: ScriptView): void;
}

// A list whose values are the keys of `names`.
function makeChoice<Value extends string>(label: string, id: string, names: Record<Value, string>) {
  const list = makeElement('select');
  list.id = id;
  const values = Object.keys(names) as Value[];
  for (const value of values) {
    const option = makeElement('option', '', names[value]);
    option.value = value;
    list.append(option);
  }
  const listLabel = makeElement('label', '', label);
  listLabel.htmlFor = id;
  const root = makeElement('div');
  root.append(listLabel, list);
  return { root, list, chosen: () => list.value as Value };
}

export function makeFaceSetting(onSave: (look: FaceLook) => void): FaceSetting {
  const section = findElement('face', HTMLElement);
  const heading = makeElement('h2', '', 'Your face in the video');
  heading.id = 'face-heading';
  const problem = makeElement('p', 'warning');
  const corner = makeChoice('Corner', 'face-corner', CORNER_NAMES);
  const size = makeChoice('Size', 'face-size', SIZE_NAMES);
  const fields = makeElement('div', 'face-fields');
  const saveButton = makeElement('button', '', 'Save corner and size');
  saveButton.type = 'button';
  fields.append(corner.root, size.root, saveButton);
  section.append(
    heading,
    makeElement('p', '', 'For all scenes that show your face. In a bottom corner it stands above the captions.'),
    fields,
    problem,
  );

  const chosen = (): FaceLook => ({ corner: corner.chosen(), size: size.chosen() });
  let savedLook: FaceLook | null = null;
  // Set from the press on the button until the page is shown with it.
  let sentLook: FaceLook | null = null;
  saveButton.addEventListener('click', () => {
    sentLook = chosen();
    onSave(sentLook);
  });

  return {
    update: ({ presenter, scenes }) => {
      const look = choiceAfterUpdate(savedLook === null ? null : chosen(), savedLook, sentLook, presenter);
      savedLook = { corner: presenter.corner, size: presenter.size };
      if (isSameLook(savedLook, sentLook)) {
        sentLook = null;
      }
      corner.list.value = look.corner;
      size.list.value = look.size;
      problem.textContent = presenter.problem ?? '';
      problem.hidden = presenter.problem === null;
      section.hidden = !hasFaceTake(scenes);
    },
  };
}
