// The camera video of one scene, by a <video> element that is not in the page.
import type { PixelSize } from '../../../../packages/render/src/frame-pixels.ts';
import type { FaceVideo, FaceVideoEvents } from './face-follower.ts';

// An element does not tell a file that is not there from one that it cannot play.
async function isThere(url: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(url, { headers: { range: 'bytes=0-0' }, signal });
    return response.ok;
  } catch {
    return false;
  }
}

// Chrome saves work for a video that is not in the page: it shows new pictures only four times a
// second, unless somebody looks at the video. Drawing one pixel of it is a look.
function makeGlance(element: HTMLVideoElement): () => void {
  const onePixel = document.createElement('canvas');
  onePixel.width = 1;
  onePixel.height = 1;
  const context = onePixel.getContext('2d');
  return () => context?.drawImage(element, 0, 0, 1, 1);
}

export function openFaceVideo(url: string, size: PixelSize, events: FaceVideoEvents): FaceVideo<HTMLCanvasElement> {
  // The element goes on to its next picture whenever it likes, so what is drawn is a copy whose
  // number is known.
  const copy = document.createElement('canvas');
  copy.width = size.width;
  copy.height = size.height;
  const context = copy.getContext('2d', { alpha: false });
  if (context === null) {
    throw new Error('This browser has no room for the camera picture. Close other tabs, then press Play again.');
  }

  const element = document.createElement('video');
  const glance = makeGlance(element);
  const closing = new AbortController();
  const { signal } = closing;
  // Without sound a browser lets it play at any time.
  element.muted = true;
  element.playsInline = true;
  element.preload = 'auto';
  element.addEventListener('loadedmetadata', events.onOpen, { signal });
  element.addEventListener('seeked', () => {
    // Otherwise it is on its way again, and this was the jump before.
    if (!element.seeking) {
      events.onSeeked();
    }
  }, { signal });
  element.addEventListener('error', async () => {
    const wasCutOff = element.error?.code === MediaError.MEDIA_ERR_NETWORK;
    const canTryAgain = wasCutOff || !(await isThere(url, signal));
    events.onFailure(canTryAgain);
  }, { signal });

  function waitForPicture(): void {
    element.requestVideoFrameCallback((_now, { mediaTime }) => {
      if (!signal.aborted) {
        waitForPicture();
        events.onPicture(mediaTime);
      }
    });
  }
  waitForPicture();
  element.src = url;

  return {
    position: () => element.currentTime,
    seek: (seconds) => {
      element.currentTime = seconds;
    },
    play: () => {
      // At its end, `play` would begin at the start again.
      if (element.paused && !element.ended) {
        // A `pause` that comes soon after makes this fail, which does not matter.
        element.play().catch(() => undefined);
      }
      glance();
    },
    pause: () => element.pause(),
    setRate: (rate) => {
      if (element.playbackRate !== rate) {
        element.playbackRate = rate;
      }
    },
    copyPicture: () => {
      context.drawImage(element, 0, 0, size.width, size.height);
      return copy;
    },
    close: () => {
      closing.abort();
      element.pause();
      // The only way to make a browser give the file and the decoder back at once.
      element.removeAttribute('src');
      element.load();
    },
  };
}
