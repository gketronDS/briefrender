// The elements of the player. They are made here and not in index.html, so that the player stays in
// one folder. Only its notes and the notes on captions stand elsewhere on the page.
import { findElement, makeElement } from '../make-element.ts';
import { VIDEO_SIZE } from './slide-canvas.ts';

// On a phone there is only room for the sign.
function makeStepButton(text: string, sign: string): HTMLButtonElement {
  const button = makeElement('button');
  button.type = 'button';
  button.setAttribute('aria-label', text);
  button.append(makeElement('span', 'player-word', text), makeElement('span', 'player-sign', sign));
  return button;
}

function makeCanvas(): HTMLCanvasElement {
  const canvas = makeElement('canvas');
  canvas.width = VIDEO_SIZE.width;
  canvas.height = VIDEO_SIZE.height;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'The picture of the video. The words of a scene are under “Narration”, its slide under “Visual”.');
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
  const unsavedNote = makeElement('p', 'player-unsaved', 'This shows the saved words, not your changes.');
  // Why there is no sound, or no video at all.
  const notice = makeElement('div', 'warning');
  // Takes the focus from a button that is hidden with the video.
  notice.tabIndex = -1;
  const outdatedNote = makeElement('p', 'warning');
  const canvas = makeCanvas();
  const slider = makeSlider();
  const place = makeElement('p', 'player-place');
  const previousButton = makeStepButton('Previous scene', '‹');
  const nextButton = makeStepButton('Next scene', '›');
  const playButton = makeElement('button', 'primary player-play', 'Play');
  playButton.type = 'button';
  const status = makeElement('p', 'player-status');
  status.setAttribute('role', 'status');
  // Everything that needs a video.
  const stage = makeElement('div', 'player-stage');
  const picture = makeElement('div', 'player-picture');
  picture.append(canvas, slider);
  const says = makeElement('div', 'player-says');
  says.append(status, unsavedNote);
  const buttons = makeElement('div', 'player-buttons');
  buttons.append(playButton, place, previousButton, nextButton, says);
  stage.append(picture, buttons);
  notice.hidden = true;
  outdatedNote.hidden = true;
  stage.hidden = true;
  section.append(stage);
  // Which scenes are shown without the face that was recorded for them.
  const faceNotes = makeElement('ul', 'quiet');
  findElement('player-notes', HTMLElement).append(outdatedNote, notice, faceNotes);
  const captionNotes = findElement('caption-notes', HTMLElement);
  return { unsavedNote, outdatedNote, notice, stage, canvas, slider, place, previousButton, playButton, nextButton, status, faceNotes, captionNotes };
}
