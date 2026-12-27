// Moves one scene's camera video to the picture that belongs to the frame. It knows nothing of the
// browser and is tested in Node.
import { FPS } from '../../../../packages/render/src/frame-time.ts';
import type { FaceWish, SceneFace } from './playback-parts.ts';

// A camera video in the browser. Its times are in seconds from its start.
export interface FaceVideo<Picture> {
  // Moves to a place. `onPicture` or `onSeeked` follows when its picture is there.
  seek(seconds: number): void;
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
}

export interface FaceParts<Picture> {
  openVideo(events: FaceVideoEvents): FaceVideo<Picture>;
  // Gives the function that calls it off.
  after(seconds: number, action: () => void): () => void;
  // Another picture is there. Never called at once.
  onChange(): void;
}

// A browser need not announce a picture that it already showed, nor any in a hidden tab.
const UNANNOUNCED_AFTER_SECONDS = 0.1;

// Not its start: there, rounding could give the picture before.
function middleOf(pictureIndex: number): number {
  return (pictureIndex + 0.5) / FPS;
}

export function makeFaceFollower<Picture>(parts: FaceParts<Picture>): SceneFace<Picture> & { close(): void } {
  let wish: FaceWish = { pictureIndex: 0, soundAt: null };
  let isOpen = false;
  let isClosed = false;
  let shown: { index: number; picture: Picture } | null = null;
  // The picture that the video is on its way to. Only one at a time: a slider asks for more places
  // than a video can reach, so the next jump goes to whatever is wished for when this one ends.
  let jumpingTo: number | null = null;

  function close(): void {
    isClosed = true;
    video.close();
  }

  function keepPicture(index: number): void {
    shown = { index, picture: video.copyPicture() };
    parts.onChange();
  }

  function jump(pictureIndex: number): void {
    jumpingTo = pictureIndex;
    video.seek(middleOf(pictureIndex));
  }

  function step(): void {
    if (!isOpen || isClosed) {
      return;
    }
    if (jumpingTo === null && shown?.index !== wish.pictureIndex) {
      jump(wish.pictureIndex);
    }
  }

  function endJump(): void {
    const reached = jumpingTo;
    jumpingTo = null;
    // The picture of an older wish is not shown.
    if (reached === wish.pictureIndex) {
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
      if (index === jumpingTo) {
        endJump();
      }
    },
    onSeeked: () => {
      const reached = jumpingTo;
      parts.after(UNANNOUNCED_AFTER_SECONDS, () => {
        if (!isClosed && reached !== null && jumpingTo === reached) {
          endJump();
        }
      });
    },
  });

  return {
    follow: (newWish) => {
      wish = newWish;
      step();
    },
    shown: () => shown,
    close,
  };
}
