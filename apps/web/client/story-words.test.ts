import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StoryFiles, StoryPage, StoryRunView, StoryView } from '../server/story-types.ts';
import { endedLine, headingFor, partsToShow, readingLine, runningWords, storyIntro } from './story-words.ts';

const THIS_TAB = { hasPrice: false, wantsNewStory: false };

function makeStory(isApproved: boolean): StoryView {
  return {
    revision: 1, isApproved, isCopied: false, question: { audience: 'client', outcome: 'Decide. ' }, title: 'Title', isOwnTitle: false,
    points: [], leftOut: [], takenOut: [], warnings: [], passages: 4, passagesRead: 4,
  };
}

function makePage(files: Partial<StoryFiles> | null, more: Partial<StoryPage> = {}): StoryPage {
  const all: StoryFiles = { sourceName: 'a.pptx', sourceProblem: null, story: null, storyProblem: null, video: 'none', canKeepSlides: true, slideWord: 'slides', slidesHavePictures: true, hasVoice: false };
  return { title: 'A', files: files === null ? null : { ...all, ...files }, run: { state: 'none' }, making: { state: 'none' }, turn: 0, noPaidReason: null, ...more };
}

const RUNNING: StoryRunView = { state: 'running', isPaid: true, isStopping: false, seconds: 65 };

function ended(result: 'proposed' | 'stopped' | 'failed', cost: { known: string; atMost: string } | 'unknown' | null, isPaid = true): StoryRunView {
  return { state: 'ended', isPaid, result, messages: [], cost };
}

test('the page shows where the project stands', () => {
  assert.deepEqual(partsToShow(makePage({}), THIS_TAB), ['question']);
  assert.deepEqual(partsToShow(makePage({ story: makeStory(false) }), THIS_TAB), ['story']);
  assert.deepEqual(partsToShow(makePage({ story: makeStory(true) }), THIS_TAB), ['story']);
  assert.deepEqual(partsToShow(makePage({ story: makeStory(true), video: 'of this story' }), THIS_TAB), ['making', 'story']);
  // A changed story is not approved any more, whatever video there is.
  assert.deepEqual(partsToShow(makePage({ story: makeStory(false), video: 'other' }), THIS_TAB), ['story']);
});

test('how a first cut ended is told first, also beside a story that is not approved', () => {
  const words = { title: 'A', sourceName: 'a.pptx', noPictures: null, doing: null };
  const story = makeStory(false);
  const ready = makePage({ story, video: 'other' }, { making: { ...words, steps: ['scenes', 'words'], state: 'ready', projectId: 'p', made: 'video', sceneTitles: [] } });
  assert.deepEqual(partsToShow(ready, THIS_TAB), ['making', 'story']);
  assert.equal(headingFor(ready, ['making', 'story']).heading, 'Your first cut is ready to watch.');
  const failed = makePage({ story }, { making: { ...words, steps: ['scenes', 'words'], state: 'failed', step: 'scenes', messages: ['No.'] } });
  assert.deepEqual(partsToShow(failed, THIS_TAB), ['making', 'story']);
  assert.equal(headingFor(failed, ['making', 'story']).heading, 'Your first cut was not made.');
});

test('a video that has a voice is not said to have none', () => {
  const intro = (hasVoice: boolean) => headingFor(makePage({ story: makeStory(true), video: 'of this story', hasVoice }), ['making', 'story']).intro;
  assert.match(intro(false), /no voice yet/);
  assert.equal(intro(true), '');
});

test('a price and the wish for another story are only of this tab, and running work goes before both', () => {
  const page = makePage({ story: makeStory(false) });
  assert.deepEqual(partsToShow(page, { hasPrice: true, wantsNewStory: true }), ['price']);
  assert.deepEqual(partsToShow(page, { hasPrice: false, wantsNewStory: true }), ['question']);
  assert.deepEqual(partsToShow(makePage(null, { run: RUNNING }), { hasPrice: true, wantsNewStory: true }), ['running']);
});

test('the heading never says that a video is there before it is', () => {
  const heading = (page: StoryPage) => headingFor(page, partsToShow(page, THIS_TAB)).heading;
  assert.equal(heading(makePage({ story: makeStory(true) })), 'Your story is approved.');
  assert.equal(heading(makePage({ story: makeStory(true), video: 'of this story' })), 'Your first cut is ready to watch.');
  assert.equal(heading(makePage({ sourceProblem: 'There is no text in it.' })), 'No story can be made from this source.');
});

test('how a run ended says what it cost, and what is not known', () => {
  assert.equal(endedLine({ state: 'none' }), null);
  assert.equal(endedLine(ended('proposed', null, false)), null);
  assert.equal(endedLine(ended('proposed', { known: '$0.04', atMost: '$0.04' })), 'This story cost $0.04.');
  assert.equal(endedLine(ended('proposed', { known: '$0.04', atMost: '$0.10' })), 'This story cost $0.04, and may have cost up to $0.10.');
  assert.equal(endedLine(ended('stopped', { known: '$0.00', atMost: '$0.10' })), 'It may have cost up to $0.10.');
  assert.equal(endedLine(ended('stopped', null)), 'Nothing was sent, so it cost nothing.');
  assert.match(endedLine(ended('failed', 'unknown')) ?? '', /not known/);
});

test('a running story says what is going on and for how long', () => {
  assert.equal(runningWords({ state: 'running', isPaid: true, isStopping: false, seconds: 65 }).time, 'Running for 1:05');
  assert.equal(runningWords({ state: 'running', isPaid: true, isStopping: true, seconds: 65 }).time, 'Stopping…');
  assert.match(runningWords({ state: 'running', isPaid: false, isStopping: false, seconds: 0 }).what, /copied/);
});

test('what of a long source is read is said, and nothing when all of it is', () => {
  assert.equal(readingLine({ passages: 4, passagesRead: 4 }), null);
  assert.match(readingLine({ passages: 90, passagesRead: null }) ?? '', /too long/);
  assert.match(readingLine({ passages: 90, passagesRead: 30 }) ?? '', /30 of its 90/);
  assert.equal(storyIntro(makeStory(false)), 'For a client. Afterwards they can: Decide.');
});
