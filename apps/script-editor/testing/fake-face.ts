// A camera video without a browser. It plays by the test's clock and does what it is told.
import type { FaceVideoEvents } from '../page/player/face-follower.ts';
import { makeFaceFollower } from '../page/player/face-follower.ts';

const FPS = 30;

// `lastPicture` is the number of the last picture that may be shown.
export function makeFakeFace(lastPicture: number) {
  const video = { position: 0, isPlaying: false, rate: 1, isClosed: false };
  const page = { isHidden: false };
  // The number of every picture asked for by a jump.
  const jumps: number[] = [];
  // The number of each picture that was shown, or the sentence that says why there is none.
  const seen: (number | string)[] = [];
  let time = 0;
  let timers: { at: number; action: () => void }[] = [];
  let events: FaceVideoEvents | null = null;

  const face = makeFaceFollower<string>({
    sceneNumber: 2,
    lastPicture,
    openVideo: (given) => {
      events = given;
      return {
        position: () => video.position,
        seek: (seconds) => {
          video.position = seconds;
          jumps.push(Math.floor(seconds * FPS));
        },
        play: () => (video.isPlaying = true),
        pause: () => (video.isPlaying = false),
        setRate: (rate) => (video.rate = rate),
        copyPicture: () => `at ${video.position.toFixed(2)}`,
        close: () => Object.assign(video, { isClosed: true, isPlaying: false }),
      };
    },
    isPageHidden: () => page.isHidden,
    after: (seconds, action) => {
      const timer = { at: time + seconds, action };
      timers.push(timer);
      return () => (timers = timers.filter((one) => one !== timer));
    },
    onChange: () => seen.push(face.shown()?.index ?? face.problem()?.sentence ?? 'nothing'),
  });
  if (events === null) {
    throw new Error('the face opened no video');
  }

  return {
    face,
    video,
    page,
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
    // The sound is in the middle of this picture.
    playing: (pictureIndex: number) => face.follow({ pictureIndex, soundAt: (pictureIndex + 0.5) / FPS }),
  };
}
