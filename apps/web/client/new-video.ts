// The page "New video": choose a source, give the video a name, watch it being made. A brief becomes
// a video at once; any other source is read, and its story comes next, on a
// page of its own. It is one document with four sections, so that the choices are kept on the way back.
import { findElement } from '../../script-editor/page/make-element.ts';
import { MAX_TITLE_LENGTH } from '../server/new-video-types.ts';
import { followMaking, isMakingShown } from './making-section.ts';
import { askAboutLink, forgetChoice, readNewVideo, sendNewVideo } from './new-video-calls.ts';
import { suggestTitle } from './new-video-words.ts';
import { sections, showProblem, showSection, showSide, showStart, startProblem } from './page-sections.ts';
import { allKindsWithSizes, fileProblem, kindByName, SOURCE_KINDS } from './source-kinds.ts';

const dropPlace = findElement('drop-place', HTMLElement);
const fileInput = findElement('file', HTMLInputElement);
const linkInput = findElement('link', HTMLInputElement);
const useLinkButton = findElement('use-link', HTMLButtonElement);
const nameProblem = findElement('name-problem', HTMLElement);
const titleInput = findElement('title', HTMLInputElement);
const makeVideoButton = findElement('make', HTMLButtonElement);

// Both null for the sample.
interface ChosenSource {
  sourceName: string;
  file: File | null;
  link: string | null;
  // Only for a link to a folder with notebooks.
  wholeFolder: boolean;
}
let chosen: ChosenSource | null = null;
// So that another source brings its own name, but a name the person typed stays.
let suggestedTitle = '';
// Goes up with each source that is chosen, so that a late answer about an earlier link is dropped.
let choiceCount = 0;

function showName(source: ChosenSource): void {
  findElement('source-name', HTMLElement).textContent = source.sourceName;
  // The sample is a brief too.
  const isBrief = source.link === null && (source.file === null || kindByName(source.file.name)?.id === 'brief');
  makeVideoButton.textContent = isBrief ? 'Make my first video' : 'Read my source';
  findElement('what-next', HTMLElement).textContent = isBrief
    ? 'Your brief says already what the video tells, so the video is made from it at once.'
    : 'Your source is read first. Then you choose what the video tells, and for whom.';
  showSide(titleInput.value, source.sourceName);
  showSection('name');
}

// ── 1. The source ────────────────────────────────────────────────────────────

function useSource(source: ChosenSource, title: string): void {
  chosen = source;
  choiceCount += 1;
  if (titleInput.value.trim() === '' || titleInput.value === suggestedTitle) {
    titleInput.value = title;
  }
  suggestedTitle = title;
  showProblem(startProblem, null);
  showProblem(nameProblem, null);
  openName(source);
}

// The second section has an entry of its own in the browser's history, so that Back leads to the
// first one. Without an entry there is none yet, or the person has gone back from it.
function openName(source: ChosenSource): void {
  if (history.state === null) {
    history.pushState('name', '');
  } else {
    history.replaceState('name', '');
  }
  showName(source);
}

async function useFile(file: File): Promise<void> {
  const problem = fileProblem(file.name, file.size);
  if (problem !== null) {
    showProblem(startProblem, problem);
    return;
  }
  const isBrief = kindByName(file.name)?.id === 'brief';
  // One that cannot be read now is told when it is sent.
  const briefText = isBrief ? await file.text().catch(() => null) : null;
  useSource({ sourceName: file.name, file, link: null, wholeFolder: false }, suggestTitle(file.name, briefText));
}

async function useLink(link: string, wholeFolder: boolean): Promise<void> {
  if (useLinkButton.disabled) {
    return;
  }
  useLinkButton.disabled = true;
  linkInput.readOnly = true;
  const countBefore = choiceCount;
  const reply = await askAboutLink(link);
  useLinkButton.disabled = false;
  linkInput.readOnly = false;
  if (choiceCount !== countBefore) {
    return;
  }
  if (reply.ok) {
    useSource({ sourceName: reply.sourceName, file: null, link, wholeFolder }, reply.title);
  } else {
    showStart(reply.messages.join(' '));
  }
}

async function useSample(): Promise<void> {
  const reply = await readNewVideo();
  // A second press, answered after the first one has led on.
  if (sections.start.hidden) {
    return;
  }
  if (reply.ok) {
    useSource({ sourceName: reply.sample.sourceName, file: null, link: null, wholeFolder: false }, reply.sample.title.slice(0, MAX_TITLE_LENGTH));
  } else {
    showProblem(startProblem, reply.messages.join(' '));
  }
}

function chooseOther(): void {
  void forgetChoice();
  changeSource();
}

function changeSource(): void {
  // Not history.back(): after a reload, or after Back during the work, that would leave the page.
  history.replaceState(null, '');
  showStart();
}

// ── 2. The name ──────────────────────────────────────────────────────────────

// Null when the file is gone or cannot be read any more.
async function readFile(file: File): Promise<ArrayBuffer | null> {
  return file.arrayBuffer().catch(() => null);
}

async function sendChoices(source: ChosenSource): Promise<string | null> {
  const bytes = source.file === null ? null : await readFile(source.file);
  if (source.file !== null && bytes === null) {
    return 'The file cannot be read any more. Was it moved or changed? Choose it again with “Change source”.';
  }
  const words = { title: titleInput.value, fileName: source.file?.name ?? null, link: source.link, wholeFolder: source.wholeFolder };
  const reply = await sendNewVideo(words, bytes);
  return reply.ok ? null : reply.messages.join(' ');
}

function backToChoices(): void {
  if (chosen !== null) {
    openName(chosen);
  }
}

async function makeChosenVideo(): Promise<void> {
  if (chosen === null || makeVideoButton.disabled) {
    return;
  }
  makeVideoButton.disabled = true;
  showProblem(nameProblem, null);
  const problem = await sendChoices(chosen);
  makeVideoButton.disabled = false;
  if (problem !== null) {
    showProblem(nameProblem, problem);
    return;
  }
  history.replaceState('making', '');
  await followMaking({ toSource: changeSource, toChoices: backToChoices, toLink: useLink });
}

// ── The page ─────────────────────────────────────────────────────────────────

function listenForDrops(): void {
  // Anywhere on the page: the browser would otherwise leave it to open the file.
  window.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropPlace.classList.add('is-drop-target');
  });
  window.addEventListener('dragleave', () => dropPlace.classList.remove('is-drop-target'));
  window.addEventListener('drop', (event) => {
    event.preventDefault();
    dropPlace.classList.remove('is-drop-target');
    const files = [...(event.dataTransfer?.files ?? [])];
    const [file] = files;
    // While a video is being made, and when a source is chosen already, a file dropped by chance changes nothing.
    if (file === undefined || isMakingShown() || !sections.name.hidden) {
      return;
    }
    // A failure and the list of notebooks say that a file can be dropped, too.
    if (sections.start.hidden) {
      changeSource();
    }
    if (files.length > 1) {
      showProblem(startProblem, 'Drop one file: a video is made from one.');
    } else {
      void useFile(file);
    }
  });
}

function setUpControls(): void {
  findElement('kinds', HTMLElement).textContent = `${allKindsWithSizes()}.`;
  fileInput.accept = SOURCE_KINDS.flatMap(({ extensions }) => extensions).join(',');
  titleInput.maxLength = MAX_TITLE_LENGTH;

  findElement('link-form', HTMLFormElement).addEventListener('submit', (event) => {
    event.preventDefault();
    void useLink(linkInput.value, false);
  });
  findElement('choose-other', HTMLButtonElement).addEventListener('click', chooseOther);
  findElement('choose-file', HTMLButtonElement).addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const [file] = fileInput.files ?? [];
    // So that choosing the same file again counts as a change.
    fileInput.value = '';
    if (file !== undefined) void useFile(file);
  });
  findElement('use-sample', HTMLButtonElement).addEventListener('click', () => void useSample());
  findElement('change-source', HTMLButtonElement).addEventListener('click', changeSource);
  titleInput.addEventListener('input', () => showSide(titleInput.value, chosen?.sourceName ?? ''));
  findElement('name-form', HTMLFormElement).addEventListener('submit', (event) => {
    event.preventDefault();
    void makeChosenVideo();
  });
  window.addEventListener('popstate', () => {
    if (isMakingShown()) {
      return;
    }
    if (history.state === 'name' && chosen !== null) {
      showName(chosen);
    } else {
      showStart();
    }
  });
}

// A browser can bring the page back as it was when a person goes back to it. What it showed is over.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    location.reload();
  }
});

// Only a reload goes on with a list of notebooks. Whoever opens "New video" wants to begin.
function isReload(): boolean {
  const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  return entry?.type === 'reload';
}

async function openPage(): Promise<void> {
  setUpControls();
  listenForDrops();
  // After a reload the entry is still the one of a later section, but the file is gone.
  history.replaceState(null, '');
  const reply = await readNewVideo();
  if (!reply.ok) {
    showStart(reply.messages.join(' '));
  } else if (reply.making.state === 'running' || (reply.making.state === 'choose' && isReload())) {
    await followMaking({ toSource: changeSource, toChoices: null, toLink: useLink });
  } else if (reply.making.state === 'failed') {
    // Perhaps it failed while no tab was open.
    showStart(`The last video, “${reply.making.title}”, was not made. ${reply.making.messages.join(' ')}`);
  } else {
    showStart();
  }
}

await openPage();
