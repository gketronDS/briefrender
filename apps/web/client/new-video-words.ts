// The sentences of the page "New video" that depend on something.
import { MAKING_STEPS, MAX_TITLE_LENGTH } from '../server/new-video-types.ts';
import type { MakingStep, MakingView } from '../server/new-video-types.ts';

export const EXAMPLE_OUTCOMES = {
  onboarding: 'Set up their account and finish their first task without help.',
  feature: 'Say what the new feature does and when to use it.',
};

// So that a deck of a hundred slides does not fill the page.
const MAX_TITLES_SHOWN = 8;

// The name of the video that is filled in: the title in a brief, or the name of the file.
export function suggestTitle(fileName: string, briefText: string | null): string {
  const nameAlone = fileName.replace(/\.[^.]*$/, '');
  return (titleInBrief(briefText) ?? nameAlone).trim().slice(0, MAX_TITLE_LENGTH);
}

function titleInBrief(briefText: string | null): string | null {
  try {
    const title: unknown = JSON.parse(briefText ?? '')?.title;
    return typeof title === 'string' && title.trim() !== '' ? title : null;
  } catch {
    // The server says what is wrong with the file, when the video is made.
    return null;
  }
}

export type StepState = 'done' | 'now' | 'waiting' | 'failed';

export interface StepLine {
  state: StepState;
  text: string;
  // Under it, smaller.
  details: string[];
}

export type ShownMaking = Exclude<MakingView, { state: 'none' }>;

function stateOf(step: MakingStep, making: ShownMaking): StepState {
  if (making.state === 'ready') {
    return 'done';
  }
  const distance = MAKING_STEPS.indexOf(step) - MAKING_STEPS.indexOf(making.step);
  if (distance === 0) {
    return making.state === 'failed' ? 'failed' : 'now';
  }
  return distance < 0 ? 'done' : 'waiting';
}

export function titlesLine(titles: string[]): string {
  const shown = titles.slice(0, MAX_TITLES_SHOWN).join(' → ');
  const moreCount = titles.length - MAX_TITLES_SHOWN;
  return moreCount > 0 ? `${shown} → and ${moreCount} more` : shown;
}

export function stepLines(making: ShownMaking): StepLine[] {
  const titles = making.state === 'ready' ? making.sceneTitles : [];
  const sceneCount = titles.length === 1 ? 'One scene' : `${titles.length} scenes`;
  const texts: Record<MakingStep, Record<StepState, string>> = {
    source: { done: 'Source ready', now: 'Reading your source…', waiting: 'Source', failed: 'Your source could not be read in' },
    // How many there are is known only when the words are there too.
    scenes: { done: titles.length === 0 ? 'Scenes arranged' : `${sceneCount} arranged`, now: 'Arranging the scenes…', waiting: 'Scenes', failed: 'The scenes could not be arranged' },
    words: { done: 'Narration and captions prepared', now: 'Preparing narration and captions…', waiting: 'Narration and captions', failed: 'Narration and captions could not be prepared' },
  };
  const problems = making.state === 'failed' ? making.messages : [];
  const details: Record<MakingStep, string[]> = {
    source: making.noPictures === null ? [making.sourceName] : [making.sourceName, making.noPictures],
    scenes: titles.length === 0 ? [] : [titlesLine(titles)],
    words: [],
  };
  return MAKING_STEPS.map((step) => {
    const state = stateOf(step, making);
    return { state, text: texts[step][state], details: state === 'failed' ? [...details[step], ...problems] : details[step] };
  });
}
