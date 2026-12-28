// The page "Story" of one project: who is watching, the price, the points, the approval and the first
// cut. What is shown follows from what the server says (partsToShow) and from three things that only
// this tab knows. So a reload, a second tab or a return tomorrow shows where the project stands. The
// page puts nothing into the browser's history: Back always leaves it.
import { findElement, makeElement, showLines } from '../../script-editor/page/make-element.ts';
import type { StoryChange } from '../../cli/src/story-results.ts';
import type { ApproveReplacement, StoryPage, StoryPrice, StoryQuestion, StoryRefusalReply, StoryView } from '../server/story-types.ts';
import { makeLink, showSteps } from './making-list.ts';
import { approve, askPrice, changeStory, keepSlides, projectAddress, propose, readPage, stopRun } from './story-calls.ts';
import { focusOn, hasTypedText, keepingFocus, showPoints, takeAllTexts, takeTextOfRemoved } from './story-points.ts';
import { askFirst, fillQuestion, forgetQuestion, setUpQuestion, showPrice, showQuestion, stopAsking } from './story-question.ts';
import { forgetWordsPrice, setUpSpokenWords, showSpokenWords } from './story-spoken.ts';
import { endedLine, headingFor, partsToShow, pointCount, runningWords } from './story-words.ts';
import type { PartName } from './story-words.ts';

const POLL_EVERY_MS = 500;

const parts: Record<PartName, HTMLElement> = {
  making: findElement('making', HTMLElement),
  words: findElement('words', HTMLElement),
  question: findElement('question', HTMLElement),
  price: findElement('price', HTMLElement),
  running: findElement('running', HTMLElement),
  story: findElement('story', HTMLElement),
};
const heading = findElement('heading', HTMLElement);
const notice = findElement('notice', HTMLElement);
const ended = findElement('ended', HTMLElement);
const priceQuestion = findElement('price-question', HTMLElement);
const priceActions = findElement('price-actions', HTMLElement);
const approvalQuestion = findElement('approval-question', HTMLElement);
const approvalActions = findElement('approval-actions', HTMLElement);

// What the server said last.
let page: StoryPage | null = null;
// The files as they were before the work that is going on.
let sourceName = '';
// What only this tab knows: a price with the question it is for, and whether the person asks for
// another story than the one there is.
let priced: { question: StoryQuestion; price: StoryPrice } | null = null;
let wantsNewStory = false;

// ── Showing ──────────────────────────────────────────────────────────────────

function say(place: HTMLElement, sentence: string | null): void {
  // Set only when it changes: a screen reader would read it again.
  if (place.textContent !== (sentence ?? '')) {
    place.textContent = sentence ?? '';
  }
  place.hidden = sentence === null;
}

function showNames({ title, files }: StoryPage): void {
  sourceName = files?.sourceName ?? sourceName;
  findElement('place', HTMLElement).textContent = title;
  findElement('side-title', HTMLElement).textContent = title;
  findElement('side-name', HTMLElement).textContent = sourceName;
  const openVideo = findElement('open-video', HTMLAnchorElement);
  openVideo.href = `${projectAddress}/`;
  openVideo.hidden = files === null || files.video === 'none';
}

function showMaking({ making, files }: StoryPage): void {
  const result = findElement('making-result', HTMLElement);
  findElement('making-steps', HTMLElement).hidden = making.state === 'none';
  if (making.state !== 'none') {
    showSteps(findElement('making-steps', HTMLElement), making);
  }
  const canPlay = making.state !== 'ready' || making.noPictures === null;
  const isThere = making.state === 'ready' || (making.state === 'none' && files?.video === 'of this story');
  const why = making.state === 'ready' && making.noPictures !== null ? [makeElement('p', '', making.noPictures)] : [];
  // Also when no steps are shown: the video was made before the app was started.
  result.replaceChildren(...why, ...(isThere ? [makeLink(canPlay ? 'Watch my first cut' : 'Open the words', `${projectAddress}/`, true), makeLink('All projects', '/')] : []));
}

function showRunning(run: StoryPage['run']): void {
  if (run.state !== 'running') {
    return;
  }
  const { what, time } = runningWords(run);
  say(findElement('running-what', HTMLElement), what);
  say(findElement('running-time', HTMLElement), time);
  findElement('stop-hint', HTMLElement).hidden = !run.isPaid;
  findElement('stop', HTMLButtonElement).disabled = run.isStopping;
}

function showList(id: string, lines: string[]): void {
  findElement(id, HTMLElement).hidden = lines.length === 0;
  showLines(findElement(`${id}-list`, HTMLElement), lines);
}

function showStory(story: StoryView, video: string): void {
  findElement('copied-line', HTMLElement).hidden = !story.isCopied;
  showPoints(findElement('story-title', HTMLElement), findElement('points', HTMLElement), story, { change: makeChanges, redraw });
  showList('left-out', story.leftOut.map(({ topic, reason }) => `${topic}: ${reason}`));
  showList('taken-out', story.takenOut.map(({ text, explanation }) => `“${text}”: ${explanation}`));

  const isMade = story.isApproved && video === 'of this story';
  findElement('approval', HTMLElement).hidden = isMade;
  findElement('approve', HTMLElement).textContent = story.isApproved ? 'Make my first cut' : 'Approve and make my first cut';
  findElement('approval-hint', HTMLElement).textContent = `${pointCount(story.points.length)}. Free, and nothing is sent.`;
  findElement('after-approval', HTMLElement).textContent = isMade
    ? 'You can still change the story. That takes your approval back, and the video stays as it is until you approve again.'
    : 'When you approve, new slides are made from these points, and the narration is copied from them, cut short where a point is long. The look of your source is not used.';
}

function show(): void {
  if (page === null) {
    return;
  }
  const shownPage = page;
  const { files, run } = shownPage;
  const names = partsToShow(shownPage, { hasPrice: priced !== null, wantsNewStory });
  const words = headingFor(shownPage, names);
  say(heading, words.heading);
  say(findElement('intro', HTMLElement), words.intro);
  say(ended, endedLine(run));
  showNames(shownPage);
  showMaking(shownPage);
  showRunning(run);
  showSpokenWords(shownPage);
  keepingFocus(() => {
    if (files !== null) {
      showQuestion(files);
      if (files.story !== null) showStory(files.story, files.video);
    }
    if (priced !== null) showPrice(priced.price, shownPage, sourceName);
  });

  const isOtherPart = names.some((name) => parts[name].hidden);
  for (const [name, part] of Object.entries(parts)) {
    part.hidden = !names.includes(name as PartName);
  }
  if (isOtherPart) {
    heading.focus();
    window.scrollTo(0, 0);
  }
}

function redraw(): void {
  show();
}

// ── Asking the server ────────────────────────────────────────────────────────

let isFollowing = false;

function currentStory(): StoryView | null {
  return page?.files?.story ?? null;
}

function isWorking(): boolean {
  return page?.run.state === 'running' || page?.making.state === 'running';
}

function isStoryRun(run: StoryPage['run']): boolean {
  return run.state === 'none' || run.what === 'story';
}

// Gives the refusal, if there is one.
async function refresh(): Promise<StoryRefusalReply | null> {
  const wasRunning = page?.run.state === 'running';
  const reply = await readPage();
  if (!reply.ok) {
    say(notice, reply.messages.join(' '));
    return reply;
  }
  if (wasRunning && reply.run.state === 'none') {
    say(notice, 'The app was started again, so this page cannot say how the last run ended. If it was a paid one, the terminal says what it may have cost, and your Anthropic account shows it.');
  }
  const isChanged = JSON.stringify(reply) !== JSON.stringify(page);
  // Also a new text for the spoken words goes up by one; the story is then the same.
  const isOtherStory = page !== null && page.turn !== reply.turn && isStoryRun(reply.run);
  page = reply;
  const story = reply.files?.story ?? null;
  const keptTexts = story === null ? [] : takeTextOfRemoved(story);
  const lostTexts = isOtherStory ? [...keptTexts, ...takeAllTexts()] : keptTexts;
  if (lostTexts.length > 0) {
    say(notice, `What you were rewording is not in the story any more. Your text was: ${lostTexts.map((text) => `“${text}”`).join(', ')}`);
  }
  if (wasRunning && reply.run.state === 'ended' && reply.run.result === 'written' && reply.run.what === 'story') {
    // The story says from now on for whom it is.
    forgetQuestion();
  }
  if (isWorking()) {
    // Whoever started it: what this tab was about to do no longer fits.
    priced = null;
    wantsNewStory = false;
    forgetWordsPrice();
  }
  if (isChanged) {
    show();
  }
  void follow();
  return null;
}

// Asks until the work has ended. After a lost answer it goes on asking.
async function follow(): Promise<void> {
  if (isFollowing || !isWorking()) {
    return;
  }
  isFollowing = true;
  let lostAnswer: string | null = null;
  while (isWorking()) {
    await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
    const refused = await refresh();
    // Only that sentence is over: refresh() may have put another one there.
    if (refused === null && lostAnswer !== null && notice.textContent === lostAnswer) {
      say(notice, null);
    }
    lostAnswer = refused?.messages.join(' ') ?? null;
  }
  isFollowing = false;
}

// One request at a time. What a person presses meanwhile does nothing, so a double click sends once.
let isAsking = false;
async function alone(work: () => Promise<void>): Promise<void> {
  if (isAsking) {
    return;
  }
  isAsking = true;
  say(notice, null);
  try {
    await work();
  } finally {
    isAsking = false;
  }
}

// Shows where things stand after a refusal, and why. An answer that was lost may hide a success, so
// then the page itself is what counts.
async function showAfterRefusal({ reason, messages }: StoryRefusalReply): Promise<void> {
  const unread = await refresh();
  if (unread === null && isWorking() && (reason === 'no_answer' || reason === 'busy')) {
    // The page shows the work itself, and a sentence about it would stay when it has ended.
    return;
  }
  if (unread === null && reason === 'no_answer') {
    say(notice, 'The answer was lost. This page shows how things stand now.');
  } else if (unread === null) {
    say(notice, messages.join(' '));
  }
}

// ── What a person does ───────────────────────────────────────────────────────

async function showNewPrice(question: StoryQuestion): Promise<void> {
  const reply = await askPrice(question);
  if (!reply.ok) {
    return showAfterRefusal(reply);
  }
  priced = { question, price: reply.price };
  stopAsking(priceQuestion, priceActions);
  show();
}

// `digest` is the one of the price on the page, and only after a press on the button that names that
// price. Null asks for the free story.
async function startProposal(digest: string | null, replace: boolean): Promise<void> {
  if (priced === null) {
    return;
  }
  const { question, price } = priced;
  const reply = await propose({ ...question, turn: price.turn, digest, replace });
  if (reply.ok) {
    priced = null;
    wantsNewStory = false;
    await refresh();
  } else if (reply.reason === 'would_replace_changes') {
    askFirst(priceQuestion, priceActions, {
      sentence: reply.messages.join(' '),
      goOn: digest === null ? 'Replace it with copied sentences' : `Approve up to ${price.atMost} and replace it`,
      goBack: 'Keep my story',
      onGoOn: () => void alone(() => startProposal(digest, true)),
    });
  } else if (reply.reason === 'approval_does_not_fit') {
    await showNewPrice(question);
    // Away from the button that pays, whose price is another one now.
    heading.focus();
    say(notice, `${reply.messages.join(' ')} This is the price now.`);
  } else {
    if (reply.reason === 'price_used') priced = null;
    await showAfterRefusal(reply);
  }
}

async function makeChanges(changes: StoryChange[]): Promise<boolean> {
  const story = currentStory();
  let isDone = false;
  await alone(async () => {
    if (story === null) {
      return;
    }
    const reply = await changeStory(story.revision, changes);
    if (reply.ok) {
      stopAsking(approvalQuestion, approvalActions);
      isDone = (await refresh()) === null;
      return;
    }
    await showAfterRefusal(reply);
    if (reply.reason === 'stale_revision') {
      say(notice, 'The story was changed in another tab, so this was not done. The page shows it as it is now. What you were typing is still here.');
    }
  });
  return isDone;
}

const ANSWERS: Record<ApproveReplacement, { goOn: string; goBack: string }> = {
  would_replace_video: { goOn: 'Make the video again', goBack: 'Keep the video as it is' },
  would_replace_brief: { goOn: 'Replace the brief', goBack: 'Keep the brief' },
};

// What is typed and not saved would not be in the video, or would be lost with the story.
function isStillRewording(): boolean {
  if (hasTypedText()) {
    say(notice, 'You are still rewording something. Save or cancel it first.');
    document.querySelector<HTMLElement>('.rewording textarea')?.focus();
  }
  return hasTypedText();
}

async function startApproval(replace: ApproveReplacement[]): Promise<void> {
  const story = currentStory();
  if (story === null) {
    return;
  }
  if (isStillRewording()) {
    return;
  }
  const reply = await approve({ revision: story.revision, replace });
  if (!reply.ok && (reply.reason === 'would_replace_video' || reply.reason === 'would_replace_brief')) {
    const { reason, messages } = reply;
    askFirst(approvalQuestion, approvalActions, { sentence: messages.join(' '), ...ANSWERS[reason], onGoOn: () => void alone(() => startApproval([...replace, reason])) });
    return;
  }
  stopAsking(approvalQuestion, approvalActions);
  await (reply.ok ? refresh() : showAfterRefusal(reply));
}

async function askAndShow(ask: () => ReturnType<typeof stopRun>): Promise<void> {
  const reply = await ask();
  await (reply.ok ? refresh() : showAfterRefusal(reply));
}

function onPress(id: string, work: () => Promise<void>): void {
  findElement(id, HTMLButtonElement).addEventListener('click', () => void alone(work));
}

function setUpControls(): void {
  setUpSpokenWords({ alone, show, refresh, showAfterRefusal, say: (sentence) => say(notice, sentence) });
  setUpQuestion((question) => void alone(() => showNewPrice(question)));
  onPress('approve-price', () => startProposal(priced?.price.digest ?? null, false));
  onPress('try-free', () => startProposal(null, false));
  onPress('stop', () => askAndShow(stopRun));
  onPress('keep-slides', () => askAndShow(keepSlides));
  onPress('approve', () => startApproval([]));
  findElement('change-answers', HTMLElement).addEventListener('click', () => {
    priced = null;
    wantsNewStory = currentStory() !== null;
    show();
  });
  findElement('ask-again', HTMLElement).addEventListener('click', () => {
    if (isStillRewording()) {
      return;
    }
    fillQuestion(currentStory()?.question ?? null);
    wantsNewStory = true;
    show();
  });
  findElement('back-to-story', HTMLElement).addEventListener('click', () => {
    wantsNewStory = false;
    show();
    focusOn('reword-title');
  });
}

window.addEventListener('beforeunload', (event) => {
  if (hasTypedText()) {
    event.preventDefault();
  }
});
// Another tab may have gone on meanwhile, and Back can bring this page back as it was.
document.addEventListener('visibilitychange', () => document.hidden || isAsking || void refresh());
window.addEventListener('pageshow', (event) => event.persisted && void refresh());

setUpControls();
await refresh();
fillQuestion(currentStory()?.question ?? null);
