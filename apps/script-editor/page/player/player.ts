// The player: plays what `render` would make now, from the manifest and the job's own
// pictures and clips, without making a video file. playback.ts decides what is shown and heard;
// this file joins it to the page.
import type { RenderManifest } from '../../../../packages/contracts/src/render-manifest.ts';
import type { PlayerReply, PlayerVideo } from '../../script-types.ts';
import { makeElement, showLines } from '../make-element.ts';
import { clockText } from '../scene-times.ts';
import { readPlayer } from '../server-calls.ts';
import { paintFrame } from './frame-painter.ts';
import { askForNewest } from './newest-answer.ts';
import type { PlaybackState } from './playback-parts.ts';
import { makePlayback } from './playback.ts';
import { lengthInSeconds, placeText, sceneIndexAt, secondsAt } from './player-clock.ts';
import { makePlayerElements } from './player-elements.ts';
import { loadSceneMedia } from './scene-media.ts';
import { makeWebSound } from './web-sound.ts';

export interface Player {
  // Asks for the video again. Called whenever the plan or the audio may have changed.
  refresh(): void;
  // Also when Play was pressed and nothing is heard yet.
  pause(): void;
  showUnsavedText(hasUnsavedText: boolean): void;
  // Moves to the start of this scene. When the video does not have it, that waits for the next video.
  goToScene(sceneId: string): void;
}

const MAX_SHOWN_REASONS = 5;
// A hidden tab draws no pictures, but the sound of the next scenes must still be started.
const HIDDEN_TICK_MS = 500;

// Only when it changed, so that a screen reader does not say the same again.
function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) {
    element.textContent = text;
  }
}

function showNotes(list: HTMLElement, notes: string[]): void {
  showLines(list, notes);
  list.hidden = notes.length === 0;
}

function firstReasons(reasons: string[]): string[] {
  const left = reasons.length - MAX_SHOWN_REASONS;
  return left > 0 ? [...reasons.slice(0, MAX_SHOWN_REASONS), `and ${left} more`] : reasons;
}

// The most pressing thing to say, or nothing.
function statusSentence(state: PlaybackState): string {
  if (state.problem !== null) {
    return state.problem;
  }
  if (state.soundStart === 'failed') {
    return 'This browser did not start the sound, and the video cannot play without it. Check the sound output of this computer, then press Play to try again.';
  }
  if (state.soundStart === 'late') {
    return 'Waiting for the sound to start…';
  }
  if (state.isLoading) {
    return 'Loading…';
  }
  return [state.soundProblem, state.faceProblem].filter((problem) => problem !== null).join(' ');
}

// `onPlace` gets the video on the page and the scene in the picture, or null twice without a video.
// It is called for every frame.
export function makePlayer(onPlace: (manifest: RenderManifest | null, sceneId: string | null) => void): Player {
  const parts = makePlayerElements();
  const { canvas, slider } = parts;
  const context = canvas.getContext('2d', { alpha: false });
  if (context === null) {
    throw new Error('this browser gives no canvas to draw on');
  }
  const playback = makePlayback({
    sound: makeWebSound(),
    loadScene: loadSceneMedia,
    drawFrame: (manifest, frame, slide: HTMLCanvasElement, face) => paintFrame(context, manifest, frame, slide, face),
    clearFrame: () => context.clearRect(0, 0, canvas.width, canvas.height),
    wallTime: () => performance.now() / 1000,
    onChange: () => showState(playback.state()),
  });
  let isFollowing = false;
  // A scene the person chose while there was no video that has it.
  let awaitedSceneId: string | null = null;

  // Follows the clock for as long as it plays.
  function follow(): void {
    if (isFollowing) {
      return;
    }
    isFollowing = true;
    const hiddenTicks = setInterval(playback.tick, HIDDEN_TICK_MS);
    const onPicture = () => {
      playback.tick();
      if (playback.state().isPlaying) {
        requestAnimationFrame(onPicture);
      } else {
        isFollowing = false;
        clearInterval(hiddenTicks);
      }
    };
    requestAnimationFrame(onPicture);
  }

  function showState(state: PlaybackState): void {
    parts.stage.hidden = state.video === null;
    if (state.video === null) {
      onPlace(null, null);
      return;
    }
    const { manifest } = state.video;
    const text = placeText(manifest, state.frame);
    slider.max = String(manifest.total_frames - 1);
    slider.value = String(state.frame);
    if (slider.getAttribute('aria-valuetext') !== text) {
      slider.setAttribute('aria-valuetext', text);
    }
    setText(parts.place, `${clockText(secondsAt(manifest, state.frame))} / ${clockText(lengthInSeconds(manifest))}`);
    setText(parts.playButton, state.isPlaying ? 'Pause' : 'Play');
    parts.playButton.classList.toggle('is-playing', state.isPlaying);
    // Not `disabled`: the button would lose the focus of a person who uses the keyboard.
    const sceneIndex = sceneIndexAt(manifest, state.frame);
    const isLastScene = sceneIndex === manifest.scenes.length - 1;
    parts.nextButton.setAttribute('aria-disabled', String(isLastScene));
    parts.previousButton.setAttribute('aria-disabled', String(state.frame === 0));
    setText(parts.status, statusSentence(state));
    onPlace(manifest, manifest.scenes[sceneIndex]?.id ?? null);
    if (state.isPlaying) {
      follow();
    }
  }

  function showNotice(sentence: string, reasons: string[], ending: string): void {
    const list = makeElement('ul');
    showLines(list, firstReasons(reasons));
    list.hidden = reasons.length === 0;
    const last = makeElement('p', '', ending);
    last.hidden = ending === '';
    parts.notice.replaceChildren(makeElement('p', '', sentence), list, last);
    parts.notice.hidden = false;
  }

  function showSoundNotice(video: PlayerVideo): void {
    const isAllSilent = video.manifest.audio_track === undefined;
    if (video.voiceProblems.length > 0) {
      const sentence = isAllSilent
        ? 'This plays without sound and with the planned lengths, because there is no audio that can be used:'
        : 'The scenes named below play without sound and with their planned lengths. The others have their sound.';
      const ending = 'The render command refuses to make the video until every scene has audio that fits, or until it is told --no-voice.';
      showNotice(sentence, video.voiceProblems, ending);
    } else if (isAllSilent) {
      showNotice('There is no audio yet, so this plays without sound and with the planned lengths. So does the video.', [], '');
    } else {
      parts.notice.hidden = true;
    }
  }

  function showReply(reply: PlayerReply): void {
    const isUnanswered = !reply.ok && reply.reason === 'no_answer';
    if (isUnanswered && playback.state().video !== null) {
      // Nothing says that the video on the page is wrong, so it stays and plays on.
      parts.outdatedNote.textContent = `This video may be out of date, because the page could not ask for the current one. ${reply.messages.join(' ')}`;
      parts.outdatedNote.hidden = false;
      return;
    }
    parts.outdatedNote.hidden = true;
    const hadFocus = parts.stage.contains(document.activeElement);
    playback.setVideo(reply.ok ? reply.video : null);
    showNotes(parts.faceNotes, reply.ok ? reply.video.facelessNotes : []);
    showNotes(parts.captionNotes, reply.ok ? reply.video.captionNotes : []);
    if (reply.ok) {
      if (awaitedSceneId !== null) {
        goToScene(awaitedSceneId);
      }
      showSoundNotice(reply.video);
      return;
    }
    showNotice('There is no video to show now:', reply.messages, '');
    if (hadFocus) {
      // The stage is hidden now. Without this a keyboard user would start again at the top.
      parts.notice.focus({ preventScroll: true });
    }
  }

  const refresh = askForNewest<PlayerReply>(readPlayer, showReply);

  function sceneStart(manifest: RenderManifest, step: -1 | 1): number | null {
    const sceneIndex = sceneIndexAt(manifest, playback.state().frame) + step;
    return manifest.scenes[Math.max(sceneIndex, 0)]?.first_frame ?? null;
  }

  function goToScene(sceneId: string): void {
    const scene = playback.state().video?.manifest.scenes.find((candidate) => candidate.id === sceneId);
    awaitedSceneId = scene === undefined ? sceneId : null;
    if (scene !== undefined) {
      playback.seek(scene.first_frame);
    }
  }

  function stepToScene(step: -1 | 1): void {
    const { video } = playback.state();
    const frame = video === null ? null : sceneStart(video.manifest, step);
    if (frame !== null) {
      playback.seek(frame);
    }
  }

  parts.playButton.addEventListener('click', () => (playback.state().isPlaying ? playback.pause() : playback.play()));
  parts.previousButton.addEventListener('click', () => stepToScene(-1));
  parts.nextButton.addEventListener('click', () => stepToScene(1));
  slider.addEventListener('input', () => playback.seek(Number(slider.value)));

  return {
    refresh: () => void refresh(),
    pause: playback.pause,
    goToScene,
    showUnsavedText: (hasUnsavedText) => void parts.unsavedNote.classList.toggle('is-shown', hasUnsavedText),
  };
}
