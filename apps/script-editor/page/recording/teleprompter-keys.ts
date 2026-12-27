// Which key does what in the teleprompter, and which scene the arrows go to. A control that has the focus keeps the keys it uses
// itself: Space presses a button, and the arrows move a slider.
export type KeyAction = 'main' | 'faster' | 'slower' | 'earlier' | 'later';

// 'field': any other control, such as a list or a sound player. It keeps every key.
export type FocusedControl = 'none' | 'button' | 'slider' | 'field';

export interface KeyPress {
  key: string;
  // The key is kept down, and the browser sends it again and again.
  isRepeat: boolean;
  // Ctrl, Alt or the command key is down too.
  hasModifier: boolean;
}

const ACTIONS: ReadonlyMap<string, KeyAction> = new Map([
  [' ', 'main'],
  ['ArrowUp', 'faster'],
  ['ArrowDown', 'slower'],
  ['ArrowLeft', 'earlier'],
  ['ArrowRight', 'later'],
]);

function isUsedBy(control: FocusedControl, key: string): boolean {
  if (control === 'button') {
    return key === ' ';
  }
  if (control === 'slider') {
    return key !== ' ';
  }
  return control === 'field';
}

// Null: the key is left to the browser. 'ignore': nobody gets it.
export function actionOfKey(press: KeyPress, focused: FocusedControl): KeyAction | 'ignore' | null {
  if (press.hasModifier) {
    return null;
  }
  // The Enter that opened the teleprompter may still be down, and must not press Start as well.
  if (press.key === 'Enter' && press.isRepeat && focused === 'button') {
    return 'ignore';
  }
  const action = ACTIONS.get(press.key);
  if (action === undefined || isUsedBy(focused, press.key)) {
    return null;
  }
  const mayRepeat = action === 'faster' || action === 'slower';
  return press.isRepeat && !mayRepeat ? 'ignore' : action;
}

export function focusedControl(target: EventTarget | null): FocusedControl {
  if (target instanceof HTMLButtonElement) {
    return 'button';
  }
  if (target instanceof HTMLInputElement) {
    const kinds: Record<string, FocusedControl> = { checkbox: 'button', range: 'slider', radio: 'slider' };
    return kinds[target.type] ?? 'field';
  }
  const isOtherField = target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement || target instanceof HTMLMediaElement;
  return isOtherField ? 'field' : 'none';
}

export function hasWords(scene: { text: string }): boolean {
  return scene.text.trim() !== '';
}

// The nearest scene with words before (-1) or after (1) the current one. The current scene may have
// left the plan. Then `earlierOrder`, the ids from when it was still there, tells its place.
export function nearestScene<Scene extends { id: string; text: string }>(
  scenes: Scene[],
  earlierOrder: string[],
  currentId: string,
  step: -1 | 1,
): Scene | null {
  const order = scenes.map((scene) => scene.id);
  const isInPlan = order.includes(currentId);
  const knownOrder = isInPlan ? order : earlierOrder;
  const index = knownOrder.indexOf(currentId);
  if (index === -1) {
    return null;
  }
  const idsInThisDirection = step === 1 ? knownOrder.slice(index + 1) : knownOrder.slice(0, index).reverse();
  for (const id of idsInThisDirection) {
    const candidate = scenes.find((scene) => scene.id === id);
    if (candidate !== undefined && hasWords(candidate)) {
      return candidate;
    }
  }
  return null;
}
