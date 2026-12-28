// Keeps one scene's camera video at the place of the sound. The sound's clock is the only clock:
// the video plays beside it by itself, and this file makes it a little faster or slower, or moves
// it, whenever the two drift apart. It knows nothing of the browser and is tested in Node.
import { FPS } from '../../../../packages/render/src/frame-time.ts';
import type { FaceWish, SceneFace } from './playback-parts.ts';

// A camera video in the browser. Its times are in seconds from its start.
export interface FaceVideo<Picture> {
  position(): number;
  // Moves to a place. `onPicture` or `onSeeked` follows when its picture is there.
  seek(seconds: number): void;
  // Called again for every picture of the screen, for as long as it should play.
  play(): void;
  pause(): void;
  setRate(rate: number): void;
  // A copy of the picture that the video shows now. The next copy may take its place.
  copyPicture(): Picture;
  // Stops playing and loading for good.
  close(): void;
}

export interface FaceVideoEvents {
  // It can be moved from now on.
  onOpen(): void;
  // The video shows another picture, the one that begins at this time.
  onPicture(startsAt: number): void;
  // The latest `seek` has ended. Its picture may come a moment later.
  onSeeked(): void;
  onFailure(canTryAgain: boolean): void;
}

export interface FaceParts<Picture> {
  sceneNumber: number;
  // It is held to the end of the scene.
  lastPicture: number;
  openVideo(events: FaceVideoEvents): FaceVideo<Picture>;
  isPageHidden(): boolean;
  // Gives the function that calls it off.
  after(seconds: number, action: () => void): () => void;
  // Another picture is there, or the face cannot be shown any more. Never called at once.
  onChange(): void;
}

// The delay of the loudspeaker is measured anew all the time and moves by a few milliseconds, so
// the sound can seem to be this much before the picture that it has already reached.
const SOUND_JITTER_SECONDS = 0.01;
// A browser gets a picture ready before its time comes, so a video that runs with the sound shows
// each one a little early. It is therefore kept a quarter of a picture behind.
const WANTED_DRIFT_SECONDS = -0.25 / FPS;
// Below this the video is left alone; up to the second it changes its speed; above that it jumps.
const SMALL_DRIFT_SECONDS = 0.012;
const LARGE_DRIFT_SECONDS = 0.25;
// Makes up for a drift in about a quarter of a second.
const CATCH_UP_PER_SECOND = 4;
// While it plays, a picture further away than this is one from before a jump.
const FAR_PICTURES = 8;
// A browser need not announce a picture that it already showed, nor any in a hidden tab.
const UNANNOUNCED_AFTER_SECONDS = 0.1;
// Then the file is given up.
const PATIENCE_SECONDS = 5;

// Not its start: there, rounding could give the picture before.
function middleOf(pictureIndex: number): number {
  return (pictureIndex + 0.5) / FPS;
}

// `drift` is how far the video is ahead of where it should be.
function rateFor(drift: number): number {
  if (Math.abs(drift) < SMALL_DRIFT_SECONDS) {
    return 1;
  }
  const rate = Math.min(Math.max(1 - drift * CATCH_UP_PER_SECOND, 0.5), 2);
  return Math.round(rate * 20) / 20;
}

function problemSentence(sceneNumber: number, canTryAgain: boolean): string {
  return canTryAgain
    ? `The camera video of scene ${sceneNumber} could not be loaded, so the speaker's face is missing here. Pause and press Play to try again.`
    : `This browser cannot play the camera video of scene ${sceneNumber}, so the speaker's face is missing here. The video has it.`;
}

export function makeFaceFollower<Picture>(parts: FaceParts<Picture>): SceneFace<Picture> & { close(): void } {
  let wish: FaceWish = { pictureIndex: 0, soundAt: null };
  let isOpen = false;
  let isClosed = false;
  let shown: { index: number; picture: Picture } | null = null;
  let problem: ReturnType<SceneFace<Picture>['problem']> = null;
  // The picture that the video is on its way to. Only one at a time: a slider asks for more places
  // than a video can reach, so the next jump goes to whatever is wished for when this one ends.
  let jumping: { to: number } | null = null;
  let callOffGivingUp: (() => void) | null = null;

  function close(): void {
    isClosed = true;
    stopWaiting();
    video.close();
  }

  function fail(canTryAgain: boolean): void {
    if (isClosed) {
      return;
    }
    close();
    shown = null;
    problem = { sentence: problemSentence(parts.sceneNumber, canTryAgain), canTryAgain };
    parts.onChange();
  }

  function waitForPicture(): void {
    callOffGivingUp ??= parts.after(PATIENCE_SECONDS, () => {
      callOffGivingUp = null;
      if (parts.isPageHidden()) {
        waitForPicture();
      } else {
        fail(true);
      }
    });
  }

  function stopWaiting(): void {
    callOffGivingUp?.();
    callOffGivingUp = null;
  }

  function keepPicture(index: number): void {
    shown = { index, picture: video.copyPicture() };
    parts.onChange();
  }

  function jump(pictureIndex: number): void {
    jumping = { to: pictureIndex };
    video.seek(middleOf(pictureIndex));
    waitForPicture();
  }

  // Null while the video stands still: when nothing plays, before the sound gets to the picture
  // that is wished for, and on the last picture.
  function soundWhenMoving(): number | null {
    const { pictureIndex, soundAt } = wish;
    const isTime = soundAt !== null && soundAt >= pictureIndex / FPS - SOUND_JITTER_SECONDS;
    return isTime && pictureIndex < parts.lastPicture ? soundAt : null;
  }

  function moveWith(soundAt: number): void {
    // Nobody sees it, and a browser may pause it anyway. It catches up when the page is shown again.
    if (parts.isPageHidden()) {
      video.pause();
      stopWaiting();
      return;
    }
    video.play();
    if (shown === null || Math.abs(shown.index - wish.pictureIndex) > 1) {
      waitForPicture();
    }
    if (jumping !== null) {
      return;
    }
    const drift = video.position() - soundAt - WANTED_DRIFT_SECONDS;
    if (Math.abs(drift) > LARGE_DRIFT_SECONDS) {
      jump(wish.pictureIndex);
    } else {
      video.setRate(rateFor(drift));
    }
  }

  function step(): void {
    if (!isOpen || isClosed) {
      return;
    }
    const soundAt = soundWhenMoving();
    if (soundAt !== null) {
      moveWith(soundAt);
      return;
    }
    video.pause();
    if (jumping !== null) {
      return;
    }
    if (shown?.index === wish.pictureIndex) {
      stopWaiting();
    } else {
      jump(wish.pictureIndex);
    }
  }

  function endJump(reached: number): void {
    jumping = null;
    stopWaiting();
    // The picture of an older wish is not shown.
    if (soundWhenMoving() === null && reached === wish.pictureIndex) {
      keepPicture(reached);
    }
    step();
  }

  const video = parts.openVideo({
    onOpen: () => {
      isOpen = true;
      step();
    },
    onPicture: (startsAt) => {
      if (isClosed) {
        return;
      }
      const index = Math.round(startsAt * FPS);
      if (jumping === null) {
        stopWaiting();
      } else if (index === jumping.to) {
        endJump(index);
      }
      const isNear = Math.abs(index - wish.pictureIndex) <= FAR_PICTURES && index <= parts.lastPicture;
      if (soundWhenMoving() !== null && isNear) {
        keepPicture(index);
      }
    },
    onSeeked: () => {
      if (soundWhenMoving() !== null) {
        jumping = null;
      }
      const arrived = jumping;
      parts.after(UNANNOUNCED_AFTER_SECONDS, () => {
        // Not when a later jump is under way by now, even one to the same picture.
        if (!isClosed && arrived !== null && jumping === arrived) {
          endJump(arrived.to);
        }
      });
    },
    onFailure: fail,
  });
  waitForPicture();

  return {
    follow: (newWish) => {
      wish = newWish;
      step();
    },
    shown: () => shown,
    problem: () => problem,
    close,
  };
}
