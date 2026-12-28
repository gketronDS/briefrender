// The script editor page. The server holds nothing about the page: what is on disk comes from
// /api/script, and what is typed lives in the text boxes until Save has succeeded.
import type { Refusal, ScriptView, ViewReply } from '../script-types.ts';
import { makeDownloadPanel } from './download-panel.ts';
import { makeLeftoverText } from './leftover-text.ts';
import { findElement, makeElement, showLines } from './make-element.ts';
import { changesInPlan, otherWordsLines } from './plan-changes.ts';
import { makePlayer } from './player/player.ts';
import type { FaceLook } from './recording/face-look.ts';
import { takeInUseSentence } from './recording/face-sentences.ts';
import { makeFaceSetting } from './recording/face-setting.ts';
import { recordTakes } from './recording/record-takes.ts';
import { makeTeleprompter } from './recording/teleprompter.ts';
import { makeSceneList } from './scene-list.ts';
import { checkScenes, clearTake, isOfThisPage, readScript, readScriptSoon, savePresenter, saveScenes, useTake } from './server-calls.ts';
import { makeVoicePanel } from './voice-panel.ts';
import type { VoicePanelHost } from './voice-panel.ts';
import { makeWorkbench } from './workbench.ts';

const saveButton = findElement('save', HTMLButtonElement);
const checkButton = findElement('check', HTMLButtonElement);
const voiceButton = findElement('go-to-voice', HTMLButtonElement);
const downloadButton = findElement('open-download', HTMLButtonElement);
const status = findElement('status', HTMLElement);
const messages = findElement('messages', HTMLElement);
const notes = findElement('notes', HTMLElement);
const checkResult = findElement('check-result', HTMLElement);
const conflict = findElement('conflict', HTMLElement);
const leftoverText = makeLeftoverText(showButtons);
const teleprompter = makeTeleprompter(() => sceneList.toPractise());
const sceneList = makeSceneList(showChangedText, keepTextOfGoneScene, { openTeleprompter, useTake: putTakeInUse, stopUsingRecording, faceProblem: () => currentView?.presenter.problem ?? null });
const faceSetting = makeFaceSetting((look) => void saveFaceLook(look));
const player = makePlayer((manifest, sceneId) => workbench.showPlace(manifest, sceneId));
const workbench = makeWorkbench(sceneList, player.goToScene);

// The plan this page was loaded with or last saved. Its revision and fingerprint go back with a
// save, so a plan that someone else changed is never written over unseen.
let currentView: ScriptView | null = null;
let isWorking = false;

// showButtons leaves these alone. #approve spends money: voice-panel.ts turns it off, in a way that
// still notices a press. Those of the player and those that only show something ask nothing of the
// server, and a voice run can last minutes. Preparing the video file has its own rule in
// download-panel.ts, and it can be stopped at any time. The buttons of a dialog, and the one that
// opens the teleprompter, belong to page/recording: a person who is speaking must be able to stop
// also while work is going on.
const BUTTONS_LEFT_ALONE = '#approve, #player button, #strip button, #tools button, #inspector-close, #voice-back, #open-download, #prepare-download, #stop-download, dialog button, .open-prompter';

const TEXT_WAS_MOVED = 'Some of your text is for a scene that is gone: it is at the top of the page.';

// The teleprompter stops the page's audio elements itself, but the player's sound has no element. A
// microphone would record it.
function openTeleprompter(sceneId: string, opener: HTMLElement): void {
  player.pause();
  teleprompter.open(sceneId, opener);
}

// Afterwards the page shows the scene that was read last, which need not be the one that was opened.
function showLastRead(sceneId: string): void {
  if (sceneList.isShown(sceneId)) {
    return;
  }
  if (workbench.select(sceneId)) {
    sceneList.focusTeleprompterButton(sceneId);
  }
}

// ── What the page shows ──────────────────────────────────────────────────────

// Why the plan on disk does not hold everything on the page, or null when it does.
function unsavedProblem(): string | null {
  if (sceneList.unsavedBlocks().length > 0) {
    return 'There is text that is not saved. The check, the voice and the video file use the saved words, so save first.';
  }
  if (leftoverText.count() > 0 || sceneList.hasUnsavedGoneText()) {
    return 'There is unsaved text for a scene that is gone. Copy it, then remove it, at the top of the page.';
  }
  return null;
}

function showButtons(): void {
  const unsavedCount = sceneList.unsavedBlocks().length;
  // A narrow window has no room for the last word; see layout.css.
  const unit = makeElement('span', 'save-unit', unsavedCount === 1 ? '\u00a0scene' : '\u00a0scenes');
  saveButton.replaceChildren(...(unsavedCount === 0 ? ['Save'] : [`Save ${unsavedCount}`, unit]));
  // Every button that asks something of the server. The text boxes stay usable.
  const buttons = document.querySelectorAll<HTMLButtonElement>(`button:not(${BUTTONS_LEFT_ALONE})`);
  buttons.forEach((button) => (button.disabled = isWorking || currentView === null));
  saveButton.disabled ||= unsavedCount === 0;
  voiceButton.disabled = currentView === null;
  downloadButton.disabled = currentView === null;
  voicePanel.showApproveButton();
  downloadPanel.showButtons();
  player.showUnsavedText(unsavedProblem() !== null);
}

function showChangedText(): void {
  showButtons();
  workbench.refresh();
}

function hideMessages(): void {
  messages.hidden = true;
}

function showMessages(heading: string, lines: string[]): void {
  const list = makeElement('ul');
  showLines(list, lines);
  messages.replaceChildren(makeElement('h2', '', heading), list);
  messages.hidden = false;
  messages.scrollIntoView({ block: 'nearest' });
}

// The conflict stays on the page until the current plan was loaded: it holds the only way on.
function showRefusal(refusal: Refusal): void {
  if (refusal.reason !== 'conflict') {
    showMessages('This did not work', refusal.messages);
    return;
  }
  conflict.hidden = false;
  conflict.scrollIntoView({ block: 'nearest' });
}

function keepTextOfGoneScene(sceneName: string, text: string): void {
  leftoverText.add(sceneName, text);
  // While work is going on, `work` says it when it has ended.
  if (!isWorking) {
    status.textContent = TEXT_WAS_MOVED;
  }
}

function showView(view: ScriptView): void {
  currentView = view;
  conflict.hidden = true;
  findElement('folder-name', HTMLElement).textContent = view.folderName;
  findElement('project-name', HTMLElement).textContent = view.folderName;
  document.title = `${view.folderName} – script editor`;
  sceneList.show(view);
  workbench.showPlan(view);
  teleprompter.planChanged();
  voicePanel.update(view);
  faceSetting.update(view);
  downloadPanel.update(view);
  player.refresh();
  showLines(findElement('check-lines', HTMLElement), view.checkLines ?? []);
  checkResult.hidden = view.checkLines === null;
  showOtherWords();
}

// The warning beside the text box is only in sight when its scene is selected, and the next save
// replaces the words of someone else.
function showOtherWords(): void {
  const names = sceneList.unsavedBlocks().filter((block) => block.hidesOtherWords()).map((block) => block.name());
  if (names.length > 0) {
    showMessages('The plan has other words for scenes you changed', otherWordsLines(names));
  }
}

function lengthSentence(view: ScriptView): string {
  return `${view.scenes.length} scenes, ${view.totalSeconds.toFixed(1)} s in all.`;
}

// ── Work, one piece at a time ────────────────────────────────────────────────

// `task` gives a sentence for the status line, or a refusal, which `showProblem` puts on the page.
async function work(doing: string, task: () => Promise<string | Refusal>, showProblem = showRefusal): Promise<void> {
  if (isWorking) {
    return;
  }
  const focused = document.activeElement;
  const leftoversBefore = leftoverText.count();
  isWorking = true;
  status.textContent = doing;
  hideMessages();
  showButtons();
  let outcome: string | Refusal;
  try {
    outcome = await task();
  } catch (error) {
    console.error(error);
    outcome = { ok: false, reason: 'refused', messages: ['The page failed because of an error in this program. Your text is still here: copy it, then reload the page.'] };
  }
  isWorking = false;
  showButtons();
  returnFocus(focused);
  if (typeof outcome === 'string') {
    status.textContent = outcome;
  } else {
    status.textContent = 'This did not work; see the message.';
    showProblem(outcome);
  }
  if (leftoverText.count() > leftoversBefore) {
    status.textContent += ` ${TEXT_WAS_MOVED}`;
    findElement('leftovers', HTMLElement).scrollIntoView({ block: 'nearest' });
  }
}

// A button that is turned off or hidden loses the focus, which would send a keyboard user to the
// top. Save stays off after a save, so the focus then goes to the line that says how it went.
function returnFocus(focused: Element | null): void {
  const active = document.activeElement;
  const wasMovedOnPurpose = active !== document.body && active !== focused;
  if (wasMovedOnPurpose || !(focused instanceof HTMLElement) || focused === document.body) {
    return;
  }
  focused.focus({ preventScroll: true });
  const cannotHoldFocus = document.activeElement !== focused || (focused instanceof HTMLButtonElement && focused.disabled);
  if (cannotHoldFocus) {
    status.focus({ preventScroll: true });
  }
}

function showReply(reply: ViewReply, sentence: (view: ScriptView) => string): string | Refusal {
  if (!reply.ok) {
    return reply;
  }
  showView(reply.view);
  return sentence(reply.view);
}

async function loadCurrentPlan(): Promise<void> {
  notes.hidden = true;
  await work('Loading…', async () => showReply(await readScript(), lengthSentence));
}

async function save(): Promise<void> {
  const view = currentView;
  const changed = sceneList.unsavedBlocks();
  if (view === null || changed.length === 0) {
    return;
  }
  notes.hidden = true;
  await work('Saving…', async () => {
    const sent = changed.map((block) => ({ block, text: block.typedText() }));
    const scenes = sent.map(({ block, text }) => ({ id: block.id, text }));
    const reply = await saveScenes({ base_revision: view.revision, base_fingerprint: view.fingerprint, scenes });
    if (!reply.ok) {
      return reply;
    }
    // Before the new view is shown, so that words typed meanwhile count as unsaved.
    sent.forEach(({ block, text }) => block.markSaved(text));
    showLines(findElement('notes-list', HTMLElement), reply.notes);
    notes.hidden = reply.notes.length === 0;
    return showReply(reply, (saved) => `Saved. ${lengthSentence(saved)}`);
  });
  if (!notes.hidden) {
    notes.scrollIntoView({ block: 'nearest' });
  }
}

async function check(): Promise<void> {
  const problem = unsavedProblem();
  if (problem !== null) {
    showMessages('Nothing was checked', [problem]);
    return;
  }
  const fingerprint = currentView?.fingerprint ?? '';
  await work('Checking…', async () => {
    const outcome = showReply(await checkScenes({ base_fingerprint: fingerprint }), () => 'Checked. Read what was compared and what was not.');
    if (typeof outcome === 'string') {
      // To the top: the sheet of a phone covers the lower part of the page.
      checkResult.scrollIntoView({ block: 'start' });
    }
    return outcome;
  });
}

// ── Recordings ───────────────────────────────────────────────────────────────

async function putTakeInUse(scene_id: string, take: number, accept_other_words: boolean, show_face: boolean): Promise<void> {
  const base_fingerprint = currentView?.fingerprint ?? '';
  await work('Putting the take in use…', async () => {
    const reply = await useTake({ base_fingerprint, scene_id, take, accept_other_words, show_face });
    const noteLines = reply.ok ? reply.notes : [];
    return showReply(reply, (view) => takeInUseSentence(view, scene_id, take, noteLines));
  });
}

async function stopUsingRecording(scene_id: string): Promise<void> {
  const base_fingerprint = currentView?.fingerprint ?? '';
  await work('Taking the recording off the scene…', async () => {
    const reply = await clearTake({ base_fingerprint, scene_id });
    const noteLines = reply.ok ? reply.notes : [];
    return showReply(reply, () => ['The scene no longer uses your recording. It is kept as a take.', ...noteLines].join(' '));
  });
}

async function saveFaceLook(look: FaceLook): Promise<void> {
  const base_fingerprint = currentView?.fingerprint ?? '';
  await work('Saving corner and size…', async () => showReply(await savePresenter({ base_fingerprint, ...look }), () => 'Saved the corner and the size of your face.'));
}

// For a take that waits to be saved, so nothing is said at the top of the page.
async function loadPlanForTake(): Promise<Refusal | null> {
  const reply = await readScriptSoon();
  if (!reply.ok) {
    return reply;
  }
  if (!isOfThisPage(reply.view)) {
    return { ok: false, reason: 'refused', messages: ['The editor in the terminal now has another job folder, so the recording was not saved there. Download it, or start the editor with the earlier folder again.'] };
  }
  showView(reply.view);
  showButtons();
  return null;
}

recordTakes(teleprompter, {
  fingerprint: () => currentView?.fingerprint ?? '',
  sceneToRecord: (sceneId) => sceneList.toRecord(sceneId),
  // Not through `work`: a take is saved also while the page is doing something else.
  showView: (view) => {
    showView(view);
    showButtons();
  },
  loadPlan: loadPlanForTake,
  say: (sentence) => (status.textContent = sentence),
});

teleprompter.listen({ closed: showLastRead });

const panelHost: Omit<VoicePanelHost, 'reload'> = {
  work,
  unsavedProblem,
  isWorking: () => isWorking,
  fingerprint: () => currentView?.fingerprint ?? '',
  loadCurrentPlan,
  showConflict: () => (conflict.hidden = false),
  showRefusal,
  say: (sentence) => (status.textContent = sentence),
};
const downloadPanel = makeDownloadPanel(panelHost);
const voicePanel = makeVoicePanel({
  ...panelHost,
  reload: async () => {
    const before = currentView;
    const reply = await readScript();
    if (!reply.ok) {
      showRefusal(reply);
      return;
    }
    showView(reply.view);
    const changes = before === null ? [] : changesInPlan(before, reply.view);
    if (changes.length > 0) {
      showMessages('plan.json was changed by something else meanwhile', changes);
    }
  },
});

saveButton.addEventListener('click', () => void save());
checkButton.addEventListener('click', () => void check());
voiceButton.addEventListener('click', () => {
  workbench.openVoice();
  voicePanel.goTo();
});
findElement('load-plan', HTMLButtonElement).addEventListener('click', () => void loadCurrentPlan());

window.addEventListener('beforeunload', (event) => {
  if (unsavedProblem() !== null) {
    event.preventDefault();
  }
});

await loadCurrentPlan();
// Only one of the two can still be going on. The voice comes last, so that what it says stays: it
// may have cost money.
await downloadPanel.followRun();
await voicePanel.followRun();
