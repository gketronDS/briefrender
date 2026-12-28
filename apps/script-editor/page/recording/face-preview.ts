// What the camera sees, small beside the line that is read, so that the eyes stay near the camera.
// It shows the square from the middle of the picture, which is what the video will show. The style
// turns it around like a mirror; that is on the screen only and never in the recording.
import { makeElement } from '../make-element.ts';

export interface FacePreview {
  root: HTMLElement;
  // Null: no camera is on.
  show(picture: MediaStream | null): void;
}

export function makeFacePreview(): FacePreview {
  const root = makeElement('video', 'face-preview');
  // The microphone is in the same stream: the person must not hear themselves.
  root.muted = true;
  root.playsInline = true;
  root.autoplay = true;
  root.hidden = true;
  root.setAttribute('aria-label', 'What the camera sees, as in a mirror');
  return {
    root,
    show: (picture) => {
      // Set again, the same picture would flicker.
      if (root.srcObject !== picture) {
        root.srcObject = picture;
      }
      root.hidden = picture === null;
    },
  };
}
