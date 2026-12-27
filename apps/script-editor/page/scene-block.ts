// One scene on the page: its slide, its words, their sources, its audio and its fact check. The
// text box stays the same element as long as the scene is on the page, so typing is not interrupted;
// everything around it is built again from each answer of the server.
import type { AudioView, SceneCheckView, SceneView, SourceLine, SourcesView, SourceView } from '../script-types.ts';
import { makeElement } from './make-element.ts';
import { makeTakeList, takeListOf } from './recording/take-list.ts';
import type { TakeActions } from './recording/take-list.ts';
import type { RecordableScene } from './recording/take-saver.ts';
import type { TeleprompterScene } from './recording/teleprompter-types.ts';
import { sceneName } from './scene-times.ts';
import { makeSlidePicture } from './slide-picture.ts';

// What the buttons of a scene ask of the page.
export interface SceneActions extends TakeActions {
  openTeleprompter(sceneId: string, opener: HTMLElement): void;
}

export interface SceneBlock {
  id: string;
  // How messages call it, such as 'Scene 2'.
  name(): string;
  // With the title of its slide.
  fullName(): string;
  root: HTMLElement;
  typedText(): string;
  hasUnsavedText(): boolean;
  // The scene as the teleprompter needs it, with the words of the text box.
  toPractise(): TeleprompterScene;
  toRecord(): RecordableScene;
  focusTeleprompterButton(): void;
  // Whether the plan got other words while there was unsaved text here, so that a save replaces them.
  hidesOtherWords(): boolean;
  // Tells the block that this text is now in plan.json.
  markSaved(text: string): void;
  // Whether the text box has the focus.
  isBeingTypedIn(): boolean;
  // The place of the scene in the plan, from 1.
  setNumber(sceneNumber: number): void;
  // Tells the block that the plan no longer has this scene. setNumber takes it back.
  markGone(): void;
  // Shows what the server says now. Unsaved text is kept.
  update(scene: SceneView): void;
}

const AUDIO_HEADINGS: Record<AudioView['state'], string> = {
  no_words: 'No words',
  none: 'No audio',
  matches: 'Matches the words',
  silent: 'Silent',
  recorded: 'Your recording',
  outdated: 'Out of date',
  unusable: 'Cannot be used',
};

// Good only for a voice that was given these words. Silence is not ready for a video, and what a
// recording says is not known.
const AUDIO_TONES: Record<AudioView['state'], string> = {
  no_words: 'neutral',
  none: 'neutral',
  matches: 'good',
  silent: 'neutral',
  recorded: 'neutral',
  outdated: 'warn',
  unusable: 'warn',
};

// Never the good colour: this check cannot say that the words are right.
const CHECK_TONES: Record<SceneCheckView['result'], string> = { not_checked: 'neutral', not_compared: 'warn', problem: 'warn', nothing_found: 'neutral' };

// A text box turns every line break into '\n'.
function asTextBoxShowsIt(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

function countWords(text: string): number {
  return text.split(/\s+/).filter((word) => word !== '').length;
}

function seconds(value: number): string {
  return `${value.toFixed(1)} s`;
}

// ── The parts around the text box ────────────────────────────────────────────

function makePart(heading: string): HTMLElement {
  const part = makeElement('section', 'part');
  part.append(makeElement('h3', '', heading));
  return part;
}

function makeTag(tone: string, text: string): HTMLElement {
  return makeElement('span', `tag ${tone}`, text);
}

function audioLabel(sceneNumber: number): string {
  return `Audio of scene ${sceneNumber}`;
}

function makeAudioPart(audio: AudioView, sceneNumber: number): HTMLElement {
  const part = makePart('Audio');
  part.append(makeTag(AUDIO_TONES[audio.state], AUDIO_HEADINGS[audio.state]), makeElement('p', '', audio.message));
  if (audio.clip === null) {
    return part;
  }
  const player = makeElement('audio', 'scene-sound');
  player.controls = true;
  player.preload = 'none';
  player.setAttribute('aria-label', audioLabel(sceneNumber));
  const caption = makeElement('p', 'quiet', `${seconds(audio.clip.seconds)}, ${audio.clip.madeBy}`);
  player.addEventListener('error', () => {
    caption.textContent = 'This browser cannot play the file. Open it from the job folder instead.';
  });
  player.src = audio.clip.url;
  part.append(player, caption);
  return part;
}

function makeCheckPart(check: SceneCheckView): HTMLElement {
  const part = makePart('Fact check of the saved words');
  const list = makeElement('ul');
  list.append(...check.lines.map((line) => makeElement('li', '', line)));
  part.append(makeTag(CHECK_TONES[check.result], check.headline), list);
  return part;
}

function makeSourceLine(line: SourceLine): HTMLElement {
  const item = makeElement('li', '', `${line.label}: `);
  if (line.href === null) {
    item.append(line.text);
    return item;
  }
  // The server sets href only for an http or https address (webAddress in scene-sources.ts).
  const link = makeElement('a', '', line.text);
  link.href = line.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  item.append(link);
  return item;
}

function makeSource(source: SourceView): HTMLElement {
  const item = makeElement('li');
  item.append(makeElement('span', 'quiet', `${source.kind}: `), source.evidence.map((text) => `“${text}”`).join(', '));
  for (const fact of source.facts) {
    const value = fact.value === null ? '' : ` (${fact.value})`;
    const block = makeElement('div', 'fact');
    const lines = makeElement('ul');
    lines.append(...fact.sourceLines.map(makeSourceLine));
    block.append(makeElement('p', '', `${fact.statement}${value}`), lines);
    item.append(block);
  }
  return item;
}

function makeSourcesPart(sources: SourcesView): HTMLElement {
  const part = makePart('Sources');
  if (sources.cited.length === 0) {
    part.append(makeElement('p', '', 'This scene cites nothing from the deck.'));
  } else {
    const list = makeElement('ul', 'sources');
    list.append(...sources.cited.map(makeSource));
    part.append(list, makeElement('p', 'quiet', 'New words keep these citations. Check that they still back what you write.'));
  }
  part.append(...sources.problems.map((problem) => makeElement('p', 'warning', problem)));
  return part;
}

function lengthText(length: SceneView['length']): string {
  if (length === null) {
    return 'This scene has no usable length in the plan.';
  }
  return `In the video: ${seconds(length.seconds)}, ${length.from === 'audio' ? 'set by the audio' : 'as planned'}.`;
}

// A place whose content is built again only when it would show something else. So sound goes on
// playing, and a link in it keeps the focus.
function makeChangingPlace(className: string) {
  const place = makeElement('div', className);
  let shown = '';
  function show(content: unknown, build: () => HTMLElement): void {
    const contentNow = JSON.stringify(content);
    if (contentNow !== shown) {
      place.replaceChildren(build());
      shown = contentNow;
    }
  }
  return { place, show };
}

// ── The block ────────────────────────────────────────────────────────────────

export function makeSceneBlock(
  first: SceneView,
  firstNumber: number,
  wordsPerSecond: number,
  onType: () => void,
  actions: SceneActions,
): SceneBlock {
  const root = makeElement('article', 'scene');
  const heading = makeElement('h2');
  const headingName = makeElement('span');
  heading.append(headingName, ' ', makeElement('span', 'quiet', first.shownId));

  const box = makeElement('textarea');
  box.rows = 5;
  const label = makeElement('label');
  const unsavedTag = makeTag('warn', 'Not saved');
  const wordCount = makeElement('p', 'quiet');
  const length = makeElement('p', 'quiet');
  // main.ts leaves this button alone when it turns the others off: it asks nothing of the server.
  const practiseButton = makeElement('button', 'open-prompter', 'Teleprompter');
  practiseButton.type = 'button';
  practiseButton.addEventListener('click', () => actions.openTeleprompter(first.id, practiseButton));
  const otherVersion = makeElement('div', 'warning');
  otherVersion.hidden = true;
  const goneNote = makeElement('p', 'warning');
  goneNote.setAttribute('role', 'status');

  // The classes `for-…` say in which part of the inspector each of these is shown; see layout.css.
  const slide = makeChangingPlace('for-visual');
  const labelLine = makeElement('div', 'label-line');
  labelLine.append(label, unsavedTag);
  const wordsPlace = makeElement('div', 'words for-narration');
  wordsPlace.append(labelLine, goneNote, box, wordCount, length, practiseButton, otherVersion);
  if (!first.canEdit) {
    box.readOnly = true;
    wordsPlace.append(makeElement('p', 'warning', 'These words cannot be changed here, because the id of this scene has a “/” in it.'));
  }
  const audio = makeChangingPlace('');
  // A place of its own, so that a new take does not stop the scene's audio while it plays.
  const takes = makeChangingPlace('');
  const soundPlace = makeElement('div', 'for-narration');
  soundPlace.append(audio.place, takes.place);
  const check = makeChangingPlace('for-narration');
  const sources = makeChangingPlace('for-visual');
  root.append(heading, wordsPlace, soundPlace, check.place, slide.place, sources.place);

  let sceneNumber = firstNumber;
  let title = first.title;
  // `idEnd` makes the ids of this block: no two blocks on the page may have the same.
  function showName(name: string, idEnd: string): void {
    heading.id = `scene-${idEnd}`;
    root.setAttribute('aria-labelledby', heading.id);
    label.textContent = `Words of ${name.toLowerCase()}`;
    box.id = `words-${idEnd}`;
    label.htmlFor = box.id;
    wordCount.id = `count-${idEnd}`;
    box.setAttribute('aria-describedby', wordCount.id);
    practiseButton.setAttribute('aria-label', `Teleprompter for ${name.toLowerCase()}`);
  }

  let isGone = false;
  const fullName = () => (isGone ? `Earlier scene ${sceneNumber}` : sceneName(sceneNumber, title));
  function showHeading(): void {
    headingName.textContent = fullName();
  }

  function setNumber(newNumber: number): void {
    sceneNumber = newNumber;
    isGone = false;
    showName(`Scene ${sceneNumber}`, String(sceneNumber));
    showHeading();
    // Changed in place, so that sound goes on playing.
    audio.place.querySelector('.scene-sound')?.setAttribute('aria-label', audioLabel(sceneNumber));
    goneNote.hidden = true;
    goneNote.textContent = '';
  }

  function markGone(): void {
    isGone = true;
    showName(`Earlier scene ${sceneNumber}`, 'gone');
    showHeading();
    goneNote.textContent = 'The plan no longer has this scene, so these words cannot be saved. When you leave this text box, what you have changed moves to the top of the page, where you can copy it.';
    goneNote.hidden = false;
  }

  // The words of plan.json as this text box shows them.
  let savedText = asTextBoxShowsIt(first.narration);
  box.value = savedText;
  const hasUnsavedText = () => box.value !== savedText;

  function showTyped(): void {
    const words = countWords(box.value);
    wordCount.textContent = `${words} ${words === 1 ? 'word' : 'words'}, about ${seconds(words / wordsPerSecond)} to speak.`;
    practiseButton.disabled = words === 0;
    unsavedTag.hidden = !hasUnsavedText();
    if (!hasUnsavedText()) {
      otherVersion.hidden = true;
    }
  }

  // The words in plan.json changed while there is unsaved text here. Both are shown; the person
  // decides, because the next save puts the text box's words in the plan.
  function showOtherVersion(planText: string): void {
    otherVersion.replaceChildren(
      makeElement('p', '', 'plan.json now has other words for this scene. Saving replaces them with yours:'),
      makeElement('blockquote', '', planText),
    );
    otherVersion.hidden = false;
  }

  function showTakes(scene: SceneView): void {
    const list = takeListOf(scene, actions.faceProblem());
    takes.show(list, () => {
      const isListOpen = takes.place.querySelector<HTMLDetailsElement>('.take-list')?.open ?? false;
      return makeTakeList(list, isListOpen, actions);
    });
  }

  let shownScene = first;
  function update(scene: SceneView): void {
    const planText = asTextBoxShowsIt(scene.narration);
    if (!hasUnsavedText()) {
      box.value = planText;
    } else if (planText !== savedText && planText !== box.value) {
      showOtherVersion(planText);
    }
    savedText = planText;
    shownScene = scene;
    length.textContent = lengthText(scene.length);
    title = scene.title;
    showHeading();

    slide.show([scene.slide, scene.slideText, sceneNumber], () => makeSlidePicture(scene.slide, sceneNumber, scene.slideText));
    audio.show(scene.audio, () => makeAudioPart(scene.audio, sceneNumber));
    showTakes(scene);
    check.show(scene.check, () => makeCheckPart(scene.check));
    sources.show(scene.sources, () => makeSourcesPart(scene.sources));
    showTyped();
  }

  box.addEventListener('input', () => {
    showTyped();
    onType();
  });
  setNumber(firstNumber);
  update(first);
  return {
    id: first.id,
    name: () => `Scene ${sceneNumber}`,
    fullName,
    root,
    typedText: () => box.value,
    hasUnsavedText,
    toPractise: () => ({ id: first.id, name: `Scene ${sceneNumber}`, text: box.value, savedText, plannedSeconds: shownScene.plannedSeconds, wordsPerSecond }),
    toRecord: () => ({ isSaved: !hasUnsavedText(), canRecord: shownScene.canRecord, wordsSha256: shownScene.wordsSha256 }),
    focusTeleprompterButton: () => practiseButton.focus(),
    hidesOtherWords: () => !otherVersion.hidden,
    markSaved: (text) => {
      savedText = text;
      showTyped();
    },
    isBeingTypedIn: () => document.activeElement === box,
    setNumber,
    markGone,
    update,
  };
}
