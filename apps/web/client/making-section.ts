// The third section of the page "New video": how far the work is, and how it ended. When a link led to
// several notebooks, a fourth one asks which.
import { findElement, makeElement } from '../../script-editor/page/make-element.ts';
import { makeButton, makeLink, showSteps } from './making-list.ts';
import { readNewVideo } from './new-video-calls.ts';
import type { NotebookChoice } from '../server/new-video-types.ts';
import type { ShownMaking } from './new-video-words.ts';
import { sections, showSection, showSide, showStart } from './page-sections.ts';

const makingHeading = findElement('making-heading', HTMLElement);
const makingIntro = findElement('making-intro', HTMLElement);
const makingSteps = findElement('making-steps', HTMLElement);
const makingResult = findElement('making-result', HTMLElement);

const POLL_EVERY_MS = 400;

// Offered after a failure.
export interface WaysBack {
  toSource: () => void;
  // Null when the page no longer has the file, as after a reload.
  toChoices: (() => void) | null;
  // `wholeFolder` when the link is the one of the folder itself.
  toLink: (link: string, wholeFolder: boolean) => void;
}

type ReadyMaking = Extract<ShownMaking, { state: 'ready' }>;

let isFollowing = false;

export function isMakingShown(): boolean {
  return isFollowing;
}

function showReady(making: ReadyMaking): void {
  const address = `/projects/${encodeURIComponent(making.projectId)}/`;
  if (making.made === 'draft') {
    // In the place of this page, so that Back leads to the choice of a source.
    location.replace(`${address}story`);
    return;
  }
  const canPlay = making.noPictures === null;
  makingIntro.textContent = 'The video is in your list. It has no voice yet: you can add one in the editor.';
  makingResult.replaceChildren(
    makeElement('h2', '', canPlay ? 'Your first cut is ready to watch.' : 'The words are ready, but the video cannot be played yet.'),
    makeLink(canPlay ? 'Watch my first cut' : 'Open the words', address, true),
    makeLink('All projects', '/'),
  );
}

function showFailed(ways: WaysBack): void {
  makingHeading.textContent = 'Your video was not made.';
  makingIntro.textContent = 'Nothing was kept of it. Your source is as it was.';
  const back = ways.toChoices === null ? [] : [makeButton('Back to my choices', ways.toChoices, true)];
  makingResult.replaceChildren(...back, makeButton('Change source', ways.toSource));
}

function showNotebooks({ link, notebooks, mayBeMore }: NotebookChoice, ways: WaysBack): void {
  const buttons = notebooks.map((notebook) => {
    const item = makeElement('li', '');
    item.append(makeButton(notebook.name, () => ways.toLink(notebook.link, false)));
    return item;
  });
  findElement('notebooks', HTMLElement).replaceChildren(...buttons);
  findElement('whole-folder', HTMLElement).replaceChildren(makeButton('Use the whole folder', () => ways.toLink(link, true)));
  findElement('more-notebooks', HTMLElement).hidden = !mayBeMore;
  showSection('choose');
}

function showMaking(making: ShownMaking, ways: WaysBack): void {
  showSide(making.title, making.sourceName);
  makingHeading.textContent = 'Your walkthrough is taking shape.';
  makingIntro.textContent = 'You can leave this page: the work goes on, and you find it in your list.';
  showSteps(makingSteps, making);
  makingResult.replaceChildren();
  if (making.state === 'ready') {
    showReady(making);
  } else if (making.state === 'failed') {
    showFailed(ways);
  }
}

// Asks until the work has ended, and shows each change once: a screen reader would read it again.
export async function followMaking(ways: WaysBack): Promise<void> {
  isFollowing = true;
  let shown = '';
  while (isFollowing) {
    const reply = await readNewVideo();
    if (!reply.ok) {
      makingIntro.textContent = reply.messages.join(' ');
      shown = '';
    } else if (reply.making.state === 'none') {
      isFollowing = false;
      showStart('The app was started again. If your video was finished before that, it is under “All projects”; if not, choose the source again.');
    } else if (reply.making.state === 'choose') {
      isFollowing = false;
      showNotebooks(reply.making, ways);
    } else {
      const now = JSON.stringify(reply.making);
      if (now !== shown) {
        showMaking(reply.making, ways);
      }
      if (sections.making.hidden) {
        showSection('making');
      }
      shown = now;
      isFollowing = reply.making.state === 'running';
    }
    if (isFollowing) {
      await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
    }
  }
}
