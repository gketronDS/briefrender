// Plays a video: which frame is shown, which sound is started, and when to wait. It knows nothing
// of the browser, which stands behind `PlaybackParts`, so all of it is tested in Node.
//
// Sound is started ahead of time, scene by scene, as each one gets loaded. Playing never goes past
// the scenes whose sound was started: where they end, the clock stops until the next one is there.
import type { RenderManifest } from '../../../../packages/contracts/src/render-manifest.ts';
import type { PlayerVideo } from '../../script-types.ts';
import type { Playback, PlaybackParts, SceneMedia } from './playback-parts.ts';
import { cameraPictureAt, clipPartFrom, frameAtTime, frameOfPlace, placeOf, sceneIndexAt, secondsSinceFrame, timeOfFrame } from './player-clock.ts';
import type { Place, RunningClock } from './player-clock.ts';
import { makeSceneWindow } from './scene-window.ts';
import { makeSoundStartWatch } from './sound-start.ts';

// Sound cannot start at once. It is also how long a slider must rest before anything is heard.
const START_DELAY_SECONDS = 0.12;

export function makePlayback<Slide, Clip>(parts: PlaybackParts<Slide, Clip>): Playback {
  const { sound } = parts;
  const soundStart = makeSoundStartWatch(sound.time, parts.wallTime);
  let video: PlayerVideo | null = null;
  let place: Place | null = null;
  let frame = 0;
  // What the canvas shows, with the number of the camera picture on it. Null when it is no frame of
  // this video.
  let drawn: { frame: number; cameraPicture: number | null } | null = null;
  let wantsToPlay = false;
  // Set while the clock decides the frame. Sound was started for every frame before `startedUntil`.
  let run: { clock: RunningClock; startedUntil: number } | null = null;

  const scenes = makeSceneWindow<SceneMedia<Slide, Clip>>((sceneIndex, signal, earlier) => {
    if (video === null) {
      throw new Error('there is no video to load a scene of');
    }
    const scene = video.manifest.scenes[sceneIndex];
    const pictureIndex = scene === undefined ? 0 : cameraPictureAt(scene, frame);
    return parts.loadScene(video, sceneIndex, signal, { knownSlide: earlier?.slide ?? null, pictureIndex, onFaceChange });
  }, update);

  // While the clock runs, `tick` sees it, just before the screen shows the next picture.
  function onFaceChange(): void {
    if (run === null) {
      update();
    }
  }

  // Draws only what is not on the canvas yet. The camera picture can come later than its frame.
  function draw(manifest: RenderManifest, media: SceneMedia<Slide, Clip>): void {
    const face = media.face?.shown() ?? null;
    const cameraPicture = face?.index ?? null;
    if (drawn?.frame !== frame || drawn.cameraPicture !== cameraPicture) {
      parts.drawFrame(manifest, frame, media.slide, face?.picture ?? null);
      drawn = { frame, cameraPicture };
    }
  }

  // Tells the faces of the present scene and the next one where the sound is.
  function leadFaces(manifest: RenderManifest): void {
    const sceneIndex = sceneIndexAt(manifest, frame);
    for (const index of [sceneIndex, sceneIndex + 1]) {
      const scene = manifest.scenes[index];
      const held = scenes.at(index);
      if (scene !== undefined && held.state === 'ready') {
        const soundAt = run === null ? null : secondsSinceFrame(run.clock, scene.first_frame, sound.heardTime());
        held.media.face?.follow({ pictureIndex: cameraPictureAt(scene, frame), soundAt });
      }
    }
  }

  function stopRun(): void {
    run = null;
    sound.stopAll();
  }

  function startLoadedScenes(manifest: RenderManifest): void {
    while (run !== null && run.startedUntil < manifest.total_frames) {
      const sceneIndex = sceneIndexAt(manifest, run.startedUntil);
      const scene = manifest.scenes[sceneIndex];
      const held = scenes.at(sceneIndex);
      const startsAt = timeOfFrame(run.clock, run.startedUntil);
      // Loaded too late to begin on its first frame: `tick` stops the clock there and starts again.
      if (scene === undefined || held.state !== 'ready' || startsAt < sound.time()) {
        return;
      }
      const part = clipPartFrom(scene, run.startedUntil);
      if (held.media.clip !== null && part !== null) {
        sound.start(held.media.clip, startsAt, part);
      }
      run.startedUntil = scene.first_frame + scene.frame_count;
    }
  }

  // Brings the loaded scenes, the canvas and the sound in line with `frame` and `wantsToPlay`.
  function update(): void {
    if (video !== null) {
      const { manifest } = video;
      const sceneIndex = sceneIndexAt(manifest, frame);
      scenes.keep([sceneIndex, sceneIndex + 1].filter((index) => index < manifest.scenes.length));
      const held = scenes.at(sceneIndex);
      if (held.state === 'ready') {
        draw(manifest, held.media);
        if (wantsToPlay) {
          run ??= { clock: { startFrame: frame, startedAt: sound.time() + START_DELAY_SECONDS }, startedUntil: frame };
          startLoadedScenes(manifest);
        }
      } else if (held.state === 'failed') {
        stopPlaying();
        showNothing();
      }
      leadFaces(manifest);
    }
    parts.onChange();
  }

  function wakeSound(): void {
    try {
      sound.wake();
      soundStart.begin();
    } catch (error) {
      console.error(error);
      soundStart.fail();
    }
  }

  function stopPlaying(): void {
    wantsToPlay = false;
    soundStart.end();
    stopRun();
    sound.rest();
  }

  function showNothing(): void {
    drawn = null;
    parts.clearFrame();
  }

  function moveByClock(): void {
    if (run === null || video === null) {
      return;
    }
    const totalFrames = video.manifest.total_frames;
    const heardFrame = frameAtTime(run.clock, sound.heardTime());
    if (heardFrame < run.startedUntil) {
      // The delay of the loudspeaker can change, but the video never goes back for it.
      frame = Math.max(frame, heardFrame);
    } else if (run.startedUntil === totalFrames) {
      frame = totalFrames - 1;
      stopPlaying();
    } else {
      frame = run.startedUntil;
      stopRun();
    }
  }

  return {
    state: () => {
      const held = video === null ? null : scenes.at(sceneIndexAt(video.manifest, frame));
      return {
        video,
        frame,
        isPlaying: wantsToPlay,
        isLoading: held?.state === 'loading',
        problem: held?.state === 'failed' ? held.problem : null,
        soundProblem: held?.state === 'ready' ? held.media.soundProblem : null,
        faceProblem: held?.state === 'ready' ? (held.media.face?.problem()?.sentence ?? null) : null,
        soundStart: soundStart.result(),
      };
    },
    play: () => {
      if (video === null || wantsToPlay) {
        return;
      }
      if (frame === video.manifest.total_frames - 1) {
        frame = 0;
      }
      wakeSound();
      wantsToPlay = soundStart.result() !== 'failed';
      scenes.forgetFailed();
      scenes.reload((media) => media.isClipMissing || media.face?.problem()?.canTryAgain === true);
      update();
    },
    pause: () => {
      moveByClock();
      stopPlaying();
      update();
    },
    seek: (wantedFrame) => {
      if (video === null) {
        return;
      }
      stopRun();
      frame = Math.min(Math.max(wantedFrame, 0), video.manifest.total_frames - 1);
      scenes.forgetFailed();
      update();
    },
    tick: () => {
      if (soundStart.check()) {
        if (soundStart.result() === 'failed') {
          stopPlaying();
        }
        parts.onChange();
      }
      if (run === null) {
        return;
      }
      moveByClock();
      // Draws only when the frame or the camera picture is another one.
      update();
    },
    setVideo: (newVideo) => {
      if (video !== null && newVideo?.digest === video.digest) {
        return;
      }
      if (video !== null) {
        moveByClock();
        place = placeOf(video.manifest, frame);
      }
      stopPlaying();
      scenes.keep([]);
      video = newVideo;
      if (newVideo === null) {
        showNothing();
      } else {
        frame = place === null ? 0 : frameOfPlace(newVideo.manifest, place);
        drawn = null;
      }
      update();
    },
  };
}
