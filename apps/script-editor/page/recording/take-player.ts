// Plays a take. The picture of a camera take is a file of its own without sound, so it follows the
// player of the sound: when that plays, pauses or jumps, the picture does too.
import type { TakeView } from '../../script-types.ts';
import { makeElement } from '../make-element.ts';

export interface PlayableTake {
  number: number;
  url: string;
  videoUrl: string | null;
}

export interface TakePlayer {
  root: HTMLElement;
  sound: HTMLAudioElement;
}

// The eye notices when the lips are further away from the sound than this.
const LARGEST_DRIFT_SECONDS = 0.1;

export function playableTake({ number, url, video }: TakeView): PlayableTake {
  return { number, url, videoUrl: video?.url ?? null };
}

// Its first picture is fetched when the person scrolls to it: a script can have a hundred takes, and a
// browser opens only so many videos at a time.
function loadWhenSeen(picture: HTMLVideoElement): void {
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      observer.disconnect();
      picture.preload = 'metadata';
    }
  });
  observer.observe(picture);
}

function makePicture(sound: HTMLAudioElement, url: string): HTMLVideoElement {
  const picture = makeElement('video', 'take-picture');
  picture.muted = true;
  picture.playsInline = true;
  picture.preload = 'none';
  picture.setAttribute('aria-label', 'Your face, as the video shows it');

  function follow(): void {
    if (picture.seeking) {
      // A jump that begins anew each time never ends on a slow computer, and shows no picture.
      return;
    }
    if (Math.abs(picture.currentTime - sound.currentTime) > LARGEST_DRIFT_SECONDS) {
      picture.currentTime = sound.currentTime;
    }
  }
  sound.addEventListener('play', () => {
    follow();
    // The sound goes on also when the picture cannot be played.
    picture.play().catch(() => undefined);
  });
  sound.addEventListener('pause', () => picture.pause());
  sound.addEventListener('ratechange', () => (picture.playbackRate = sound.playbackRate));
  for (const name of ['seeking', 'timeupdate'] as const) {
    sound.addEventListener(name, follow);
  }
  picture.addEventListener('seeked', () => {
    // The sound may have jumped again meanwhile. While it plays, its next `timeupdate` sees to that.
    if (sound.paused) {
      follow();
    }
  });
  picture.addEventListener('error', () => (picture.hidden = true));
  picture.src = url;
  loadWhenSeen(picture);
  return picture;
}

export function makeTakePlayer({ number, url, videoUrl }: PlayableTake): TakePlayer {
  const sound = makeElement('audio');
  sound.controls = true;
  sound.preload = 'none';
  sound.setAttribute('aria-label', `Take ${number}`);
  sound.src = url;
  const root = makeElement('div', 'take-player');
  if (videoUrl !== null) {
    root.append(makePicture(sound, videoUrl));
  }
  root.append(sound);
  return { root, sound };
}
