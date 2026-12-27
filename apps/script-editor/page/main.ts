// The script editor page. The server holds nothing about the page: what is on disk comes from
// /api/script, and what is typed lives in the text boxes until Save has succeeded.
import type { Refusal, ScriptView, ViewReply } from '../script-types.ts';
import { findElement, makeElement, showLines } from './make-element.ts';
import { makeSceneBlock } from './scene-block.ts';
import type { SceneBlock } from './scene-block.ts';
import { checkScenes, readScript, saveScenes } from './server-calls.ts';
import { makeVoicePanel } from './voice-panel.ts';

const saveButton = findElement('save', HTMLButtonElement);
const checkButton = findElement('check', HTMLButtonElement);
const voiceButton = findElement('go-to-voice', HTMLButtonElement);
const status = findElement('status', HTMLElement);
const messages = findElement('messages', HTMLElement);
const notes = findElement('notes', HTMLElement);
const checkResult = findElement('check-result', HTMLElement);
const sceneList = findElement('scenes', HTMLElement);
const leftovers = findElement('leftovers', HTMLElement);

// The plan this page was loaded with or last saved. Its revision and fingerprint go back with a
// save, so a plan that someone else changed is never written over unseen.
let currentView: ScriptView | null = null;
let blocks: SceneBlock[] = [];
let isWorking = false;

// ── What the page shows ──────────────────────────────────────────────────────

function unsavedBlocks(): SceneBlock[] {
  return blocks.filter((block) => block.hasUnsavedText());
}

function showButtons(): void {
  const unsavedCount = unsavedBlocks().length;
  saveButton.textContent = unsavedCount === 0 ? 'Save' : `Save ${unsavedCount} ${unsavedCount === 1 ? 'scene' : 'scenes'}`;
  // Every button that asks something of the server. The text boxes stay usable.
  const buttons = document.querySelectorAll<HTMLButtonElement>('button');
  buttons.forEach((button) => (button.disabled = isWorking || currentView === null));
  saveButton.disabled ||= unsavedCount === 0;
  voiceButton.disabled = currentView === null;
}

function hideMessages(): void {
  messages.hidden = true;
}

function showMessages(heading: string, lines: string[], extra: HTMLElement[] = []): void {
  const list = makeElement('ul');
  showLines(list, lines);
  messages.replaceChildren(makeElement('h2', '', heading), list, ...extra);
  messages.hidden = false;
  messages.scrollIntoView({ block: 'nearest' });
}

function showRefusal(refusal: Refusal): void {
  if (refusal.reason !== 'conflict') {
    showMessages('This did not work', refusal.messages);
    return;
  }
  const reloadButton = makeElement('button', '', 'Load the current plan and keep my text');
  reloadButton.type = 'button';
  reloadButton.addEventListener('click', () => void loadCurrentPlan());
  const explanation = makeElement('p', '', 'Your text is still here. Load the current plan to compare, then save again.');
  showMessages('plan.json was changed by someone or something else', refusal.messages, [explanation, reloadButton]);
}

// Text typed for scenes that the plan no longer has is shown apart, so that it is not lost.
function keepLeftoverText(lost: SceneBlock[]): void {
  for (const block of lost) {
    const box = makeElement('textarea');
    box.readOnly = true;
    box.value = block.typedText();
    box.setAttribute('aria-label', 'Unsaved text of a scene that is gone');
    findElement('leftover-list', HTMLElement).append(box);
  }
  leftovers.hidden = leftovers.hidden && lost.length === 0;
}

function showScenes(view: ScriptView): void {
  const isSameList = blocks.length === view.scenes.length && blocks.every((block, index) => block.id === view.scenes[index]?.id);
  if (isSameList) {
    blocks.forEach((block, index) => block.update(view.scenes[index] as ScriptView['scenes'][number]));
    return;
  }
  // Another list of scenes: new blocks, but a scene that is still there keeps its text box.
  const earlier = new Map(blocks.map((block) => [block.id, block]));
  const unsaved = unsavedBlocks();
  blocks = view.scenes.map((scene, index) => {
    const block = makeSceneBlock(scene, index + 1, view.wordsPerSecond, showButtons);
    const before = earlier.get(scene.id);
    if (before?.hasUnsavedText()) {
      block.takeUnsavedText(before);
    }
    return block;
  });
  sceneList.replaceChildren(...blocks.map((block) => block.root));
  const newIds = new Set(view.scenes.map((scene) => scene.id));
  keepLeftoverText(unsaved.filter((block) => !newIds.has(block.id)));
}

function showView(view: ScriptView): void {
  currentView = view;
  findElement('folder-name', HTMLElement).textContent = view.folderName;
  document.title = `${view.folderName} – script editor`;
  showScenes(view);
  voicePanel.update(view);
  showLines(findElement('check-lines', HTMLElement), view.checkLines ?? []);
  checkResult.hidden = view.checkLines === null;
}

function lengthSentence(view: ScriptView): string {
  return `${view.scenes.length} scenes, ${view.totalSeconds.toFixed(1)} s in all.`;
}

// ── Work, one piece at a time ────────────────────────────────────────────────

// `work` gives a sentence for the status line, or the refusal to show.
async function work(doing: string, task: () => Promise<string | Refusal>): Promise<void> {
  if (isWorking) {
    return;
  }
  const focused = document.activeElement;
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
  // A button that is turned off loses the focus, which would send a keyboard user to the top.
  if (document.activeElement === document.body && focused instanceof HTMLElement) {
    focused.focus();
  }
  if (typeof outcome === 'string') {
    status.textContent = outcome;
    return;
  }
  status.textContent = 'This did not work; see the message.';
  showRefusal(outcome);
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
  const changed = unsavedBlocks();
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
}

// The check and the voice read plan.json, so unsaved words would silently be left out.
function savedPlan(): string | null {
  if (unsavedBlocks().length > 0) {
    showMessages('Save first', ['There is text that is not saved. The check and the voice use the saved words.']);
    return null;
  }
  return currentView?.fingerprint ?? null;
}

async function check(): Promise<void> {
  const fingerprint = savedPlan();
  if (fingerprint === null) {
    return;
  }
  await work('Checking…', async () => showReply(await checkScenes({ base_fingerprint: fingerprint }), () => 'Checked. Read what was compared and what was not.'));
}

const voicePanel = makeVoicePanel({
  work,
  savedPlan,
  reload: async () => {
    const reply = await readScript();
    if (reply.ok) {
      showView(reply.view);
    } else {
      showRefusal(reply);
    }
  },
});

saveButton.addEventListener('click', () => void save());
checkButton.addEventListener('click', () => void check());
voiceButton.addEventListener('click', () => voicePanel.goTo());

window.addEventListener('beforeunload', (event) => {
  if (unsavedBlocks().length > 0) {
    event.preventDefault();
  }
});

await loadCurrentPlan();
await voicePanel.followRun();
