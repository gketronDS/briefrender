// A camera video without a browser. It does what it is told.
import type { FaceVideoEvents } from '../page/player/face-follower.ts';
import { makeFaceFollower } from '../page/player/face-follower.ts';

const FPS = 30;

export function makeFakeFace() {
  const video = { position: 0, isClosed: false };
  // The number of every picture asked for by a jump.
  const jumps: number[] = [];
  // The number of each picture that was shown.
  const seen: (number | string)[] = [];
  let time = 0;
  let timers: { at: number; action: () => void }[] = [];
  let events: FaceVideoEvents | null = null;

  const face = makeFaceFollower<string>({
    openVideo: (given) => {
      events = given;
      return {
        seek: (seconds) => {
          video.position = seconds;
          jumps.push(Math.floor(seconds * FPS));
        },
        copyPicture: () => `at ${video.position.toFixed(2)}`,
        close: () => (video.isClosed = true),
      };
    },
    after: (seconds, action) => {
      const timer = { at: time + seconds, action };
      timers.push(timer);
      return () => (timers = timers.filter((one) => one !== timer));
    },
    onChange: () => seen.push(face.shown()?.index ?? 'nothing'),
  });
  if (events === null) {
    throw new Error('the face opened no video');
  }

  return {
    face,
    video,
    jumps,
    seen,
    browser: events as FaceVideoEvents,
    // The browser shows this picture of the video.
    present: (index: number) => (events as FaceVideoEvents | null)?.onPicture(index / FPS),
    wait: (seconds: number) => {
      time += seconds;
      for (const timer of timers.filter((one) => one.at <= time)) {
        timers = timers.filter((one) => one !== timer);
        timer.action();
      }
    },
    still: (pictureIndex: number) => face.follow({ pictureIndex, soundAt: null }),
  };
}
