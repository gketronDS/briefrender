// A player without a browser: its clock, its loads and its canvas are moved by the test.
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import type { SceneMedia } from '../page/player/playback-parts.ts';
import { makePlayback } from '../page/player/playback.ts';
import type { PlayerVideo } from '../script-types.ts';

// Each scene as [id, frames]. Every scene has a clip of its own length.
export function videoOf(digest: string, lengths: [string, number][]): PlayerVideo {
  let firstFrame = 0;
  const scenes = lengths.map(([id, frameCount]) => {
    const scene = { id, first_frame: firstFrame, frame_count: frameCount, audio: { path: `${id}.wav`, sha256: '', duration_ms: (frameCount * 1000) / 30 } };
    firstFrame += frameCount;
    return scene;
  });
  const manifest = { scenes, total_frames: firstFrame } as unknown as RenderManifest;
  return { manifest, digest, pictures: [], clips: [], presenters: [], fonts: [], captionNotes: [], facelessNotes: [], voiceProblems: [] };
}

interface Load {
  digest: string;
  sceneIndex: number;
  // The slide of an earlier load of this scene.
  knownSlide: string | null;
  isAborted: () => boolean;
  finish: (media?: Partial<SceneMedia<string, string>>) => Promise<void>;
  fail: (sentence: string) => Promise<void>;
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

export function makeFakePlayer() {
  // The seconds of the sound's clock, and how much later the person hears them.
  const clock = { time: 10, latency: 0 };
  // The seconds of the wall clock. With `isStuck`, the browser does not start the sound's clock.
  const wall = { time: 500, isStuck: false };
  const loads: Load[] = [];
  // 'clip@time+offset' for every sound that was started and not stopped.
  let sounds: string[] = [];
  const sound: { failure: Error | null } = { failure: null };
  // 'slide:frame', or 'nothing' for a cleared canvas.
  const drawn: string[] = [];
  const player = makePlayback<string, string>({
    sound: {
      wake: () => {
        if (sound.failure !== null) {
          throw sound.failure;
        }
      },
      rest: () => undefined,
      time: () => clock.time,
      heardTime: () => clock.time - clock.latency,
      start: (clip, at, part) => sounds.push(`${clip}@${at.toFixed(2)}+${part.offset.toFixed(2)}`),
      stopAll: () => (sounds = []),
    },
    loadScene: (video, sceneIndex, signal, knownSlide) =>
      new Promise((resolve, reject) => {
        const name = `${video.digest}${sceneIndex + 1}`;
        loads.push({
          digest: video.digest,
          sceneIndex,
          knownSlide,
          isAborted: () => signal.aborted,
          finish: (media) => (resolve({ slide: name, clip: name, soundProblem: null, isClipMissing: false, ...media }), settle()),
          fail: (sentence) => (reject(new Error(sentence)), settle()),
        });
      }),
    drawFrame: (_manifest, frame, slide) => drawn.push(`${slide}:${frame}`),
    clearFrame: () => drawn.push('nothing'),
    wallTime: () => wall.time,
    onChange: () => undefined,
  });

  // Ends every load that is still wanted, also those that this starts.
  async function finishLoads(): Promise<void> {
    for (const load of loads.splice(0)) {
      if (!load.isAborted()) {
        await load.finish();
      }
    }
  }
  function moveClock(seconds: number): void {
    wall.time += seconds;
    if (!wall.isStuck) {
      clock.time += seconds;
    }
    player.tick();
  }
  return { player, clock, wall, sound, loads, drawn, sounds: () => sounds, finishLoads, moveClock };
}
