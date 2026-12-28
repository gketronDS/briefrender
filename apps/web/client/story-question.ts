// The question who is watching and what for, and the price of a story. What is typed is remembered
// in this browser until there is a story: the story itself then says for whom it is.
import { findElement, makeElement, showLines } from '../../script-editor/page/make-element.ts';
import { STORY_LIMITS } from '../server/story-types.ts';
import type { Audience, StoryFiles, StoryPage, StoryPrice, StoryQuestion } from '../server/story-types.ts';
import { makeButton } from './making-list.ts';
import { projectAddress } from './story-calls.ts';
import { EXAMPLE_OUTCOMES, gapsHeading, readingLine } from './story-words.ts';

const form = findElement('question-form', HTMLFormElement);
const outcomeInput = findElement('outcome', HTMLTextAreaElement);
const MEMORY_KEY = `story-question:${projectAddress}`;

function audienceInputs(): HTMLInputElement[] {
  return [...form.querySelectorAll<HTMLInputElement>('input[name="audience"]')];
}

function readQuestion(): StoryQuestion {
  const chosen = audienceInputs().find((input) => input.checked);
  // The form is not sent without a choice.
  return { audience: (chosen?.value ?? 'client') as Audience, outcome: outcomeInput.value };
}

// ── Remembering ──────────────────────────────────────────────────────────────

function remember(): void {
  const audience = audienceInputs().find((input) => input.checked)?.value ?? null;
  try {
    localStorage.setItem(MEMORY_KEY, JSON.stringify({ audience, outcome: outcomeInput.value }));
  } catch {
    // A browser may not allow it. The person then types it again.
  }
}

export function forgetQuestion(): void {
  try {
    localStorage.removeItem(MEMORY_KEY);
  } catch {
    // Nothing was remembered either.
  }
}

function remembered(): { audience: unknown; outcome: unknown } | null {
  try {
    return JSON.parse(localStorage.getItem(MEMORY_KEY) ?? 'null');
  } catch {
    return null;
  }
}

export function fillQuestion(story: StoryQuestion | null): void {
  const { audience, outcome } = remembered() ?? story ?? { audience: null, outcome: '' };
  audienceInputs().forEach((input) => (input.checked = input.value === audience));
  outcomeInput.value = typeof outcome === 'string' ? outcome : '';
}

// ── The question ─────────────────────────────────────────────────────────────

export function setUpQuestion(onAsk: (question: StoryQuestion) => void): void {
  outcomeInput.maxLength = STORY_LIMITS.outcome;
  form.addEventListener('input', remember);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    onAsk(readQuestion());
  });
  const useExample = (text: string) => () => {
    outcomeInput.value = text;
    remember();
  };
  findElement('example-onboarding', HTMLElement).addEventListener('click', useExample(EXAMPLE_OUTCOMES.onboarding));
  findElement('example-feature', HTMLElement).addEventListener('click', useExample(EXAMPLE_OUTCOMES.feature));
}

function showSentence(id: string, sentence: string | null): void {
  const place = findElement(id, HTMLElement);
  place.textContent = sentence ?? '';
  place.hidden = sentence === null;
}

export function showQuestion(files: StoryFiles): void {
  showSentence('source-problem', files.sourceProblem);
  showSentence('story-problem', files.storyProblem);
  // Without a source that can be read there is nothing to propose from.
  form.hidden = files.sourceProblem !== null;
  findElement('back-to-story', HTMLElement).hidden = files.story === null;
  findElement('keep', HTMLElement).hidden = !files.canKeepSlides;
  const { slideWord } = files;
  showSentence('keep-heading', `Or keep my ${slideWord} as they are`);
  showSentence('keep-text', `The video shows your ${slideWord} just as they look, and the narration repeats what stands on them. This is free and nothing is sent.`);
  showSentence('keep-slides', `Keep my ${slideWord} as they are`);
  findElement('keep-warning', HTMLElement).hidden = files.slidesHavePictures;
}

// ── The price ────────────────────────────────────────────────────────────────

export function showPrice(price: StoryPrice, page: StoryPage, sourceName: string): void {
  const canPay = page.noPaidReason === null;
  showSentence('at-most', `at most ${price.atMost}`);
  showSentence('expected', `Expected: about ${price.expected}. The run stops before it can cost more than ${price.atMost}.`);
  showSentence('what-is-sent', `${canPay ? 'What is sent' : 'What would be sent'}: the text of “${sourceName}” and your two answers, to Anthropic. The pictures in it are not sent.`);
  showSentence('tracking', canPay ? price.tracking : null);
  showSentence('how-much-is-read', readingLine(price));
  showSentence('no-paid', page.noPaidReason);
  findElement('gaps', HTMLElement).hidden = price.gaps.length === 0;
  showSentence('gaps-heading', gapsHeading(price.gaps.length));
  showLines(findElement('gaps-list', HTMLElement), price.gaps.map(({ place, reason }) => `${place}: ${reason}`));

  const approveButton = findElement('approve-price', HTMLButtonElement);
  approveButton.hidden = !canPay;
  approveButton.textContent = `Approve up to ${price.atMost} and propose`;
  // The red button is the next step that is possible.
  findElement('try-free', HTMLElement).classList.toggle('primary', !canPay);
}

// ── A question before something is replaced ──────────────────────────────────

export interface Choice {
  sentence: string;
  goOn: string;
  goBack: string;
  onGoOn: () => void;
}

// Stands in the place of the buttons that led to it, so there is one thing to decide.
export function askFirst(place: HTMLElement, usualButtons: HTMLElement, { sentence, goOn, goBack, onGoOn }: Choice): void {
  const back = () => {
    stopAsking(place, usualButtons);
    usualButtons.querySelector<HTMLElement>('button:not([hidden])')?.focus();
  };
  const actions = makeElement('div', 'actions');
  const goOnButton = makeButton(goOn, onGoOn, true);
  actions.append(goOnButton, makeButton(goBack, back));
  place.replaceChildren(makeElement('p', '', sentence), actions);
  place.hidden = false;
  usualButtons.hidden = true;
  // Not the button that replaces something: a second press of Enter would go on at once.
  actions.querySelectorAll('button')[1]?.focus();
}

export function stopAsking(place: HTMLElement, usualButtons: HTMLElement): void {
  place.hidden = true;
  place.replaceChildren();
  usualButtons.hidden = false;
}
