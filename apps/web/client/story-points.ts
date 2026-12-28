// The title and the points of a story, with everything a person can do with them. All of it is built
// again after each change; what is being typed lives in `typed`, outside the elements, so it stays.
// Every text goes in as text, never as HTML.
import { makeElement } from '../../script-editor/page/make-element.ts';
import type { StoryChange } from '../../cli/src/story-results.ts';
import { STORY_LIMITS } from '../server/story-types.ts';
import type { PointView, QuoteView, StatementView, StoryView } from '../server/story-types.ts';
import { makeButton } from './making-list.ts';

export interface PointsHost {
  // Makes the changes, and shows the story as it is then. True when they were made.
  change(changes: StoryChange[]): Promise<boolean>;
  // Shows the same story again.
  redraw(): void;
}

// By id: a point, a statement or 'title'. A text is in here while its box is open.
const typed = new Map<string, { text: string; before: string }>();
// The one thing whose removal is being asked about, or null.
let askedToRemove: string | null = null;

export function hasTypedText(): boolean {
  return [...typed.values()].some(({ text, before }) => text !== before);
}

// Text boxes whose point or statement is gone. Their text would vanish without a word.
export function takeTextOfRemoved(story: StoryView): string[] {
  const ids = new Set(['title', ...story.points.flatMap((point) => [point.id, ...point.statements.map(({ id }) => id)])]);
  const removed = [...typed].filter(([id]) => !ids.has(id));
  removed.forEach(([id]) => typed.delete(id));
  return removed.map(([, { text }]) => text);
}

// For another story: its texts have the same ids, so what was typed for this one would stand there.
export function takeAllTexts(): string[] {
  const changed = [...typed.values()].filter(({ text, before }) => text !== before);
  typed.clear();
  return changed.map(({ text }) => text);
}

// ── The keyboard ─────────────────────────────────────────────────────────────

// Elements are replaced by new ones, so what has the focus is known by a name of its own.
function named<Kind extends HTMLElement>(element: Kind, name: string): Kind {
  element.dataset.focus = name;
  return element;
}

export function focusOn(...names: string[]): void {
  for (const name of names) {
    const element = document.querySelector<HTMLElement>(`[data-focus="${name}"]`);
    if (element !== null) {
      element.focus();
      return;
    }
  }
}

// Runs `draw` and gives the focus back, with the place in the text where the person was typing.
export function keepingFocus(draw: () => void): void {
  const before = document.activeElement;
  const name = before instanceof HTMLElement ? before.dataset.focus : undefined;
  const place = before instanceof HTMLTextAreaElement ? before.selectionStart : null;
  draw();
  if (name === undefined || document.activeElement === before) {
    return;
  }
  focusOn(name);
  const after = document.activeElement;
  if (after instanceof HTMLTextAreaElement && place !== null) {
    after.setSelectionRange(place, place);
  }
}

// ── A text that can be reworded ──────────────────────────────────────────────

interface EditableText {
  id: string;
  // 'the title', 'point 2', for people who hear the page.
  label: string;
  text: string;
  isOwnWords: boolean;
  limit: number;
  tag: 'h2' | 'h3' | 'p';
  toChange: (text: string) => StoryChange;
  warnings: string[];
}

function quietButton(text: string, label: string, name: string, onPress: () => void): HTMLButtonElement {
  const button = named(makeButton(text, onPress), name);
  button.classList.add('is-quiet');
  button.setAttribute('aria-label', `${text}: ${label}`);
  return button;
}

function openText({ id, text }: EditableText, host: PointsHost): void {
  typed.set(id, { text, before: text });
  host.redraw();
  focusOn(`text-${id}`);
}

function closeText(id: string, host: PointsHost): void {
  typed.delete(id);
  host.redraw();
  focusOn(`reword-${id}`);
}

function makeTextBox(editable: EditableText, host: PointsHost): HTMLElement {
  const { id, label, limit } = editable;
  const form = makeElement('form', 'rewording');
  const box = named(makeElement('textarea'), `text-${id}`);
  box.rows = 2;
  box.maxLength = limit;
  box.value = typed.get(id)?.text ?? editable.text;
  box.setAttribute('aria-label', `New words for ${label}, up to ${limit} characters`);
  box.addEventListener('input', () => typed.set(id, { text: box.value, before: editable.text }));
  const save = async () => {
    if (box.value.trim() === '' || box.value === editable.text) {
      closeText(id, host);
      return;
    }
    const sent = box.value;
    if (await host.change([editable.toChange(sent)])) {
      closeText(id, host);
    }
  };
  // Enter saves: a title or a statement is one line.
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      void save();
    } else if (event.key === 'Escape') {
      closeText(id, host);
    }
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void save();
  });
  const saveButton = makeElement('button', 'button', 'Save');
  saveButton.type = 'submit';
  const actions = makeElement('div', 'actions');
  actions.append(saveButton, makeButton('Cancel', () => closeText(id, host)), makeElement('span', 'hint', `Up to ${limit} characters`));
  form.append(box, actions);
  return form;
}

function makeEditable(editable: EditableText, host: PointsHost, more: HTMLElement[] = []): HTMLElement {
  const { id, tag, text, label, isOwnWords, warnings } = editable;
  const block = makeElement('div', 'editable');
  const warningLines = warnings.map((warning) => makeElement('p', 'problem', warning));
  if (typed.has(id)) {
    block.append(makeTextBox(editable, host), ...warningLines);
    return block;
  }
  const actions = makeElement('div', 'quiet-actions');
  actions.append(quietButton('Reword', label, `reword-${id}`, () => openText(editable, host)), ...more);
  block.append(makeElement(tag, '', text), ...(isOwnWords ? [makeElement('p', 'own-words', 'In your words')] : []), ...warningLines, actions);
  return block;
}

// ── Removing ─────────────────────────────────────────────────────────────────

function makeRemoveButton(id: string, label: string, host: PointsHost): HTMLButtonElement {
  return quietButton('Remove', label, `remove-${id}`, () => {
    askedToRemove = id;
    host.redraw();
    focusOn(`confirm-${id}`);
  });
}

// A removed text cannot be brought back, so it takes a second press. Null when nobody asked.
function makeRemoveQuestion(id: string, sentence: string, change: StoryChange, focusAfter: string, host: PointsHost): HTMLElement | null {
  if (askedToRemove !== id) {
    return null;
  }
  const question = makeElement('div', 'ask');
  const remove = async () => {
    askedToRemove = null;
    if (await host.change([change])) {
      typed.delete(id);
    }
    host.redraw();
    focusOn(focusAfter, 'reword-title');
  };
  const keep = () => {
    askedToRemove = null;
    host.redraw();
    focusOn(`remove-${id}`);
  };
  const actions = makeElement('div', 'actions');
  actions.append(named(makeButton('Remove it', () => void remove()), `confirm-${id}`), makeButton('Keep it', keep));
  question.append(makeElement('p', '', sentence), actions);
  return question;
}

// ── Points ───────────────────────────────────────────────────────────────────

function makeQuote({ text, place, url }: QuoteView): HTMLElement {
  const quote = makeElement('figure', 'quote');
  const caption = makeElement('figcaption', 'quiet', place);
  if (url?.startsWith('https://')) {
    const link = makeElement('a', '', 'Open it there');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', `Open ${place} in a new tab`);
    caption.append(' · ', link);
  }
  quote.append(makeElement('blockquote', '', `“${text}”`), caption);
  return quote;
}

function makeStatement(statement: StatementView, position: string, isLastText: boolean, warnings: string[], host: PointsHost): HTMLElement {
  const { id, text, isOwnWords, quotes } = statement;
  const label = `${position}, “${text}”`;
  const row = makeElement('li', 'statement');
  const claim = makeEditable(
    { id, label, text, isOwnWords, limit: STORY_LIMITS.statement, tag: 'p', warnings, toChange: (newText) => ({ kind: 'reword_statement', statement_id: id, text: newText }) },
    host,
    isLastText ? [] : [makeRemoveButton(id, label, host)],
  );
  claim.classList.add('claim');
  claim.prepend(makeElement('p', 'small-heading', 'THE STORY SAYS'));
  const question = makeRemoveQuestion(id, 'Remove this sentence and its quotes?', { kind: 'remove_statement', statement_id: id }, `reword-${id.replace(/_.*/, '')}`, host);
  if (question !== null) {
    claim.append(question);
  }
  const support = makeElement('div', 'support');
  support.append(makeElement('p', 'small-heading', isOwnWords ? 'YOUR SOURCE SAID, BEFORE YOU REWORDED IT' : 'YOUR SOURCE SAYS'), ...quotes.map(makeQuote));
  row.append(claim, support);
  return row;
}

function makePoint(point: PointView, index: number, story: StoryView, host: PointsHost): HTMLElement {
  const { id, heading, statements } = point;
  const pointCount = story.points.length;
  const position = `point ${index + 1}`;
  const warningsOf = (textId: string) => story.warnings.filter((warning) => warning.id === textId).map(({ message }) => message);
  const move = (to: number, pressed: string, other: string) => async () => {
    await host.change([{ kind: 'move_point', point_id: id, to }]);
    // At the top there is no "Move up" any more.
    focusOn(pressed, other);
  };
  const [up, down] = [`up-${id}`, `down-${id}`];
  const actions = [
    ...(index > 0 ? [quietButton('Move up', position, up, () => void move(index - 1, up, down)())] : []),
    ...(index < pointCount - 1 ? [quietButton('Move down', position, down, () => void move(index + 1, down, up)())] : []),
    ...(pointCount > 1 ? [makeRemoveButton(id, position, host)] : []),
  ];
  const card = makeElement('li', 'point');
  const head = makeEditable(
    { id, label: `the heading of ${position}`, text: heading, isOwnWords: point.isOwnWords, limit: STORY_LIMITS.heading, tag: 'h3', warnings: warningsOf(id), toChange: (text) => ({ kind: 'reword_heading', point_id: id, text }) },
    host,
    actions,
  );
  const neighbour = story.points[index + 1] ?? story.points[index - 1];
  const question = makeRemoveQuestion(id, `Remove point ${index + 1} with everything under it?`, { kind: 'remove_point', point_id: id }, `reword-${neighbour?.id}`, host);
  const list = makeElement('ol', 'statements');
  // Without its only sentence a point is gone, so the point's own "Remove" is the way.
  const isLastText = statements.length === 1;
  list.append(...statements.map((statement, number) => makeStatement(statement, `${position}, sentence ${number + 1}`, isLastText, warningsOf(statement.id), host)));
  card.append(makeElement('p', 'number', String(index + 1)), head, ...(question === null ? [] : [question]), list);
  return card;
}

export function showPoints(titlePlace: HTMLElement, list: HTMLElement, story: StoryView, host: PointsHost): void {
  const warnings = story.warnings.filter(({ id }) => id === 'title').map(({ message }) => message);
  const title = makeEditable(
    { id: 'title', label: 'the title', text: story.title, isOwnWords: story.isOwnTitle, limit: STORY_LIMITS.title, tag: 'h2', warnings, toChange: (text) => ({ kind: 'reword_title', text }) },
    host,
  );
  titlePlace.replaceChildren(title);
  list.replaceChildren(...story.points.map((point, index) => makePoint(point, index, story, host)));
}
