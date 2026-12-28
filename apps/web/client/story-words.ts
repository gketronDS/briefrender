// Which part of the page "Story" is shown, and its sentences that depend on something.
import type { StoryPage, StoryPrice, StoryRunView, StoryView, WordsView } from '../server/story-types.ts';
import { clockTime } from './project-words.ts';

export const EXAMPLE_OUTCOMES = {
  onboarding: 'Set up their account and finish their first task without help.',
  feature: 'Say what the new feature does and when to use it.',
};

export type PartName = 'making' | 'words' | 'question' | 'price' | 'running' | 'story';

// What only this tab knows.
export interface TabState {
  hasPrice: boolean;
  // There is a story, but the person asks for another one.
  wantsNewStory: boolean;
}

// The parts to show, the first one with the page's heading. Work that is going on comes first,
// whatever this tab was about to do, so that a second tab shows it too.
export function partsToShow(page: StoryPage, tab: TabState): PartName[] {
  if (page.run.state === 'running') {
    return ['running'];
  }
  if (page.making.state === 'running') {
    return ['making'];
  }
  if (tab.hasPrice) {
    return ['price'];
  }
  const story = page.files?.story ?? null;
  if (tab.wantsNewStory) {
    return ['question'];
  }
  // They belong to the video, whether or not it is the one of this story.
  const words: PartName[] = (page.files?.words ?? null) === null ? [] : ['words'];
  if (story === null) {
    // After "Keep my slides as they are" there is no story to go on with.
    if (page.making.state === 'ready') {
      return ['making', ...words];
    }
    return page.making.state === 'failed' ? ['making', ...words, 'question'] : [...words, 'question'];
  }
  // How the latest making ended is told in any case, also when it was "Keep my slides as they are".
  const hasCut = page.making.state !== 'none' || (story.isApproved && page.files?.video === 'of this story');
  return hasCut ? ['making', ...words, 'story'] : [...words, 'story'];
}

const LEAVE_PAGE = 'You can leave this page: the work goes on, and you find it here again.';

function voiceLine({ files }: StoryPage): string {
  return files?.hasVoice === false ? 'It has no voice yet: you can add one in the editor.' : '';
}

function storyHeading(page: StoryPage, story: StoryView): { heading: string; intro: string } {
  const { isApproved } = story;
  if (page.making.state === 'failed') {
    const kept = isApproved ? 'Your story is approved and kept.' : 'Your story below is as it was.';
    return { heading: 'Your first cut was not made.', intro: `${kept} You can try again.` };
  }
  if (!isApproved && page.making.state === 'ready') {
    return makingHeading(page);
  }
  if (!isApproved) {
    return { heading: 'Is this the story you want to tell?', intro: storyIntro(story) };
  }
  const isMade = page.files?.video === 'of this story';
  return isMade ? { heading: 'Your first cut is ready to watch.', intro: voiceLine(page) } : { heading: 'Your story is approved.', intro: 'The first cut of it is not made yet.' };
}

function makingHeading(page: StoryPage): { heading: string; intro: string } {
  const { making } = page;
  if (making.state === 'running') {
    return { heading: 'Your first cut is being made.', intro: LEAVE_PAGE };
  }
  const canPlay = making.state === 'ready' && making.noPictures === null;
  return canPlay ? { heading: 'Your first cut is ready to watch.', intro: voiceLine(page) } : { heading: 'The words are ready, but the video cannot be played yet.', intro: '' };
}

export function headingFor(page: StoryPage, parts: PartName[]): { heading: string; intro: string } {
  const story = page.files?.story ?? null;
  if (parts.includes('story') && story !== null) {
    return storyHeading(page, story);
  }
  if (parts.includes('running') && page.run.state === 'running' && page.run.what === 'words') {
    return { heading: 'The spoken words are being written.', intro: `${LEAVE_PAGE} Until then the video keeps the words it has.` };
  }
  if (parts.includes('running')) {
    return { heading: 'Your story is being written.', intro: LEAVE_PAGE };
  }
  if (parts.includes('price')) {
    return { heading: 'What this story can cost', intro: 'Nothing is sent before you approve.' };
  }
  if (parts.includes('question')) {
    if (page.files !== null && page.files.sourceProblem !== null) {
      return { heading: 'No story can be made from this source.', intro: '' };
    }
    return { heading: 'Who is watching, and what for?', intro: questionIntro(page) };
  }
  return makingHeading(page);
}

function questionIntro({ files }: StoryPage): string {
  if (files?.story) {
    return 'A new story takes the place of the one you have. A video that is made already stays until you approve the new story.';
  }
  return files?.video === 'other' ? 'There is a video already. It stays as it is until you approve a story.' : 'Your source is read. A useful story starts with who it is for.';
}

function whatRuns({ what, isPaid }: StoryRunView & { state: 'running' }): string {
  if (what === 'words') {
    return 'A model of Anthropic reads your slides and writes what is said to each of them.';
  }
  return isPaid
    ? 'A model of Anthropic reads your source and writes the points. Then a second reading checks each point against your source.'
    : 'Sentences are copied from your source.';
}

export function runningWords(run: StoryRunView & { state: 'running' }): { what: string; time: string } {
  const what = whatRuns(run);
  return { what, time: run.isStopping ? 'Stopping…' : `Running for ${clockTime(run.seconds)}` };
}

// How the last proposal ended, or null when there is nothing to say.
export function endedLine(run: StoryRunView): string | null {
  if (run.state !== 'ended') {
    return null;
  }
  const line = [...run.messages, ...costSentence(run)].join(' ');
  return line === '' ? null : line;
}

function costSentence({ what, isPaid, result, cost }: StoryRunView & { state: 'ended' }): string[] {
  if (!isPaid) {
    return [];
  }
  if (cost === null) {
    return ['Nothing was sent, so it cost nothing.'];
  }
  if (cost === 'unknown') {
    return ['What it cost is not known; your Anthropic account shows it.'];
  }
  if (cost.atMost === '$0.00') {
    return ['It cost nothing: the answers of an earlier run were used again.'];
  }
  if (result !== 'written') {
    return [`It may have cost up to ${cost.atMost}.`];
  }
  const written = what === 'words' ? 'These words' : 'This story';
  return [cost.known === cost.atMost ? `${written} cost ${cost.known}.` : `${written} cost ${cost.known}, and may have cost up to ${cost.atMost}.`];
}

// Null when all of the source is read at once.
export function readingLine({ passages, passagesRead }: Pick<StoryPrice, 'passages' | 'passagesRead'>): string | null {
  if (passagesRead === null) {
    return `Your source is too long to be read at once. A small model first picks what matters from its ${passages} passages, and the story is written from those.`;
  }
  return passagesRead < passages ? `Your source is not read whole: ${passagesRead} of its ${passages} passages are used.` : null;
}

export function gapsHeading(count: number): string {
  return count === 1 ? 'One part of your source could not be read or trusted' : `${count} parts of your source could not be read or trusted`;
}

const VIEWERS = { client: 'a client', public: 'the public', executive: 'an executive' } as const;

export function storyIntro({ question, passages, passagesRead }: StoryView): string {
  const reading = readingLine({ passages, passagesRead });
  return [`For ${VIEWERS[question.audience]}. Afterwards they can: ${question.outcome.replace(/[.\s]+$/, '')}.`, ...(reading === null ? [] : [reading])].join(' ');
}

// For the same slides a model's answers are used again, so asking once more would change nothing.
export const canHaveNewWords = ({ areCopied, areChanged }: WordsView) => areCopied || areChanged;

export function spokenWordsLine({ areCopied, areChanged, viewer }: WordsView): string {
  const forWhom = viewer === null ? '' : ` for ${VIEWERS[viewer.audience]}`;
  const changed = areChanged ? ' You have changed some of them in the editor.' : '';
  if (!areCopied && areChanged) {
    return `A model wrote them${forWhom}, and you have changed some of them in the editor. A model can be wrong: read them before you show the video.`;
  }
  if (!areCopied) {
    return `A model wrote them${forWhom}. Read them in the editor before you show the video: a model can be wrong.`;
  }
  return `For now they repeat your slides.${changed} A model can write what a speaker would say${forWhom} instead. You see the price first.`;
}

export function pointCount(count: number): string {
  return count === 1 ? 'One point' : `${count} points`;
}
