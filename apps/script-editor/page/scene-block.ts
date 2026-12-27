// One scene on the page: its slide, its words, their sources, its audio and its fact check. The
// text box stays the same element as long as the page is open, so typing is never interrupted;
// everything around it is built again from each answer of the server.
import type { AudioView, SceneCheckView, SceneView, SourceLine, SourcesView, SourceView } from '../script-types.ts';
import { makeElement } from './make-element.ts';
import { makeSlidePicture } from './slide-picture.ts';

export interface SceneBlock {
  id: string;
  // How messages call it, such as 'Scene 2'.
  name: string;
  root: HTMLElement;
  typedText(): string;
  hasUnsavedText(): boolean;
  // Tells the block that this text is now in plan.json.
  markSaved(text: string): void;
  // Goes on with the text typed in an earlier block of the same scene.
  takeUnsavedText(earlier: SceneBlock): void;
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

function makeAudioPart(audio: AudioView, sceneNumber: number): HTMLElement {
  const part = makePart('Audio');
  part.append(makeTag(AUDIO_TONES[audio.state], AUDIO_HEADINGS[audio.state]), makeElement('p', '', audio.message));
  if (audio.clip === null) {
    return part;
  }
  const player = makeElement('audio');
  player.controls = true;
  player.preload = 'none';
  player.setAttribute('aria-label', `Audio of scene ${sceneNumber}`);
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

// ── The block ────────────────────────────────────────────────────────────────

export function makeSceneBlock(first: SceneView, sceneNumber: number, wordsPerSecond: number, onType: () => void): SceneBlock {
  const root = makeElement('article', 'card scene');
  const heading = makeElement('h2', '', `Scene ${sceneNumber} `);
  heading.id = `scene-${sceneNumber}`;
  heading.append(makeElement('span', 'quiet', first.shownId));
  root.setAttribute('aria-labelledby', heading.id);

  const box = makeElement('textarea');
  box.id = `words-${sceneNumber}`;
  box.rows = 5;
  const label = makeElement('label', '', `Words of scene ${sceneNumber}`);
  label.htmlFor = box.id;
  const unsavedTag = makeTag('warn', 'Not saved');
  const wordCount = makeElement('p', 'quiet');
  wordCount.id = `count-${sceneNumber}`;
  box.setAttribute('aria-describedby', wordCount.id);
  const length = makeElement('p', 'quiet');
  const otherVersion = makeElement('div', 'warning');
  otherVersion.hidden = true;

  const slidePlace = makeElement('div', 'slide-place');
  const labelLine = makeElement('div', 'label-line');
  labelLine.append(label, unsavedTag);
  const wordsPlace = makeElement('div', 'words');
  wordsPlace.append(labelLine, box, wordCount, length, otherVersion);
  if (!first.canEdit) {
    box.readOnly = true;
    wordsPlace.append(makeElement('p', 'warning', 'These words cannot be changed here, because the id of this scene has a “/” in it.'));
  }
  const parts = makeElement('div', 'parts');
  root.append(heading, slidePlace, wordsPlace, parts);

  // The words of plan.json as this text box shows them.
  let savedText = asTextBoxShowsIt(first.narration);
  box.value = savedText;
  const hasUnsavedText = () => box.value !== savedText;

  function showTyped(): void {
    const words = countWords(box.value);
    wordCount.textContent = `${words} ${words === 1 ? 'word' : 'words'}, about ${seconds(words / wordsPerSecond)} to speak.`;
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

  // A slide or a player that has not changed is left alone, so that sound goes on playing.
  let shownSlide = '';
  let shownParts = '';
  function update(scene: SceneView): void {
    const planText = asTextBoxShowsIt(scene.narration);
    if (!hasUnsavedText()) {
      box.value = planText;
    } else if (planText !== savedText && planText !== box.value) {
      showOtherVersion(planText);
    }
    savedText = planText;
    length.textContent = lengthText(scene.length);

    const slideNow = JSON.stringify([scene.slide, scene.slideText]);
    if (slideNow !== shownSlide) {
      slidePlace.replaceChildren(makeSlidePicture(scene.slide, sceneNumber, scene.slideText));
      shownSlide = slideNow;
    }
    const partsNow = JSON.stringify([scene.audio, scene.sources, scene.check]);
    if (partsNow !== shownParts) {
      parts.replaceChildren(makeAudioPart(scene.audio, sceneNumber), makeSourcesPart(scene.sources), makeCheckPart(scene.check));
      shownParts = partsNow;
    }
    showTyped();
  }

  box.addEventListener('input', () => {
    showTyped();
    onType();
  });
  update(first);
  return {
    id: first.id,
    name: `Scene ${sceneNumber}`,
    root,
    typedText: () => box.value,
    hasUnsavedText,
    markSaved: (text) => {
      savedText = text;
      showTyped();
    },
    takeUnsavedText: (earlier) => {
      box.value = earlier.typedText();
      if (hasUnsavedText()) {
        showOtherVersion(savedText);
      }
      showTyped();
    },
    update,
  };
}
