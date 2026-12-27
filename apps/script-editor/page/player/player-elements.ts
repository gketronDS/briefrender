// The elements of the section "Video". They are made here and not in index.html, so that the
// player stays in one folder.
import { findElement, makeElement } from '../make-element.ts';
import { VIDEO_SIZE } from './slide-canvas.ts';

function makeButton(text: string): HTMLButtonElement {
  const button = makeElement('button', '', text);
  button.type = 'button';
  return button;
}

function makeCanvas(): HTMLCanvasElement {
  const canvas = makeElement('canvas');
  canvas.width = VIDEO_SIZE.width;
  canvas.height = VIDEO_SIZE.height;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'The picture of the video. The words and the slide of each scene are below.');
  return canvas;
}

function makeSlider(): HTMLInputElement {
  const slider = makeElement('input');
  slider.type = 'range';
  slider.min = '0';
  slider.step = '1';
  slider.setAttribute('aria-label', 'Place in the video');
  return slider;
}

export function makePlayerElements() {
  const section = findElement('player', HTMLElement);
  const unsavedNote = makeElement('p', 'tag warn player-unsaved', 'This shows the saved words, not your changes.');
  // Why there is no sound, or no video at all.
  const notice = makeElement('div', 'warning');
  // Takes the focus from a button that is hidden with the video.
  notice.tabIndex = -1;
  const outdatedNote = makeElement('p', 'warning');
  const canvas = makeCanvas();
  const slider = makeSlider();
  const place = makeElement('p', 'player-place');
  const previousButton = makeButton('Previous scene');
  const playButton = makeButton('Play');
  playButton.classList.add('primary');
  const nextButton = makeButton('Next scene');
  const buttons = makeElement('div', 'actions');
  buttons.append(previousButton, playButton, nextButton);
  const status = makeElement('p', 'player-status');
  status.setAttribute('role', 'status');
  // Everything that needs a video.
  const stage = makeElement('div', 'player-stage');
  stage.append(canvas, slider, place, buttons, status);
  const captionNotes = makeElement('ul', 'quiet');
  notice.hidden = true;
  outdatedNote.hidden = true;
  stage.hidden = true;
  const heading = makeElement('h2', '', 'Video');
  heading.id = 'player-heading';
  const top = makeElement('div', 'player-top');
  top.append(heading, unsavedNote);
  section.append(top, outdatedNote, notice, stage, captionNotes);
  return { unsavedNote, outdatedNote, notice, stage, canvas, slider, place, previousButton, playButton, nextButton, status, captionNotes };
}
