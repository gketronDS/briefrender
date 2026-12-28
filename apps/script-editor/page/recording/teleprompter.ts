// The teleprompter: a dialog over the whole window that moves the words of a scene up at reading
// speed. It knows nothing of a microphone. A recorder can listen to what happens here, hold it back
// as a guard, and put its own controls into `slot`.
import { findElement, makeElement } from '../make-element.ts';
import { makeMovingWords } from './moving-words.ts';
import { makeReadingOptions } from './reading-options.ts';
import { makeReadingPace, resultSentence } from './reading-pace.ts';
import { makeTeleprompterControls, onClick, setAvailable } from './teleprompter-controls.ts';
import { actionOfKey, focusedControl, hasWords, nearestScene } from './teleprompter-keys.ts';
import type { KeyAction } from './teleprompter-keys.ts';
import { makeTeleprompterNotice } from './teleprompter-notice.ts';
import type { LeaveWish, Phase, RunEnd, Teleprompter, TeleprompterGuard, TeleprompterListener, TeleprompterScene } from './teleprompter-types.ts';

const COUNTDOWN_SECONDS = 3;
// How long before the first movement a recorder begins: many people speak a little too early.
const PREPARE_MS = 300;
// The second press of a double click on "Done", or of Space after the last word, must not begin anew,
// nor cancel a countdown that has just begun by itself.
const HOLD_MAIN_MS = 500;
const MAIN_BUTTON_TEXTS: Record<Phase, string> = {
  ready: 'Start',
  countdown: 'Cancel',
  running: 'Pause',
  after_words: 'Finish',
  paused: 'Go on',
  ended: 'Start again',
};

function pauseSounds(): void {
  const players = [...document.querySelectorAll<HTMLMediaElement>('audio, video')];
  // One without sound may go on, as the picture of the person's own camera must.
  players.filter((player) => !player.muted).forEach((player) => player.pause());
}

// `readScenes` gives the scenes as they are on the page at that moment, in the order of the plan.
export function makeTeleprompter(readScenes: () => TeleprompterScene[]): Teleprompter {
  const words = makeMovingWords();
  const notice = makeTeleprompterNotice();
  const controls = makeTeleprompterControls();
  const dialog = makeElement('dialog', 'prompter');
  const stage = makeElement('div', 'prompter-stage');
  const besideWords = makeElement('div', 'prompter-beside');
  stage.append(words.root, besideWords, notice.root);
  dialog.append(stage, controls.root);
  document.body.append(dialog);

  const listeners: TeleprompterListener[] = [];
  let guard: TeleprompterGuard | null = null;
  // Null while the dialog is closed.
  let scene: TeleprompterScene | null = null;
  // The ids of the plan when `scene` was last in it.
  let sceneOrder: string[] = [];
  let opener: HTMLElement | null = null;
  let phase: Phase = 'ready';
  let wordCount = 0;
  let pace = makeReadingPace(0, 0);
  let countdownEndsAt = 0;
  // Whether the guard was told that this countdown is nearly over.
  let isPrepared = false;
  // Until then the main button starts and cancels nothing; see HOLD_MAIN_MS.
  let mainHeldUntil = 0;
  // Of the scene before, when the teleprompter goes on by itself. Empty from the end of the countdown.
  let earlierResult = '';
  // Counts what was asked for while the guard is still thinking: only the latest wish is followed.
  let latestWishNumber = 0;
  let nextFrame = 0;
  const options = makeReadingOptions(controls, {
    onSpeed: (wordsPerMinute) => pace.setWordsPerMinute(wordsPerMinute, performance.now()),
    onTextSize: (size) => {
      dialog.dataset.textSize = String(size);
      words.measureAgain();
    },
  });

  // ── The scene ──────────────────────────────────────────────────────────────

  function neighbour(step: -1 | 1): TeleprompterScene | null {
    return scene === null ? null : nearestScene(readScenes(), sceneOrder, scene.id, step);
  }

  function setPhase(newPhase: Phase): void {
    phase = newPhase;
    controls.main.textContent = MAIN_BUTTON_TEXTS[phase];
    const isSpeaking = phase === 'running' || phase === 'after_words' || phase === 'paused';
    if (!isSpeaking && document.activeElement === controls.done) {
      // Otherwise Space would press a button that does nothing now.
      controls.main.focus();
    }
    setAvailable(controls.done, isSpeaking);
    dialog.dataset.phase = phase;
    tell((listener) => listener.phaseChanged?.(newPhase));
  }

  function showScene(newScene: TeleprompterScene): void {
    scene = newScene;
    showPlace();
    wordCount = words.show(scene.text, `Words of ${scene.name.toLowerCase()}`);
    pace = makeReadingPace(wordCount, options.wordsPerMinute());
    notice.hide();
    setPhase('ready');
    tell((listener) => listener.shown?.(newScene));
  }

  // The name of the scene and what lies before and after it.
  function showPlace(): void {
    if (scene === null) {
      return;
    }
    const order = readScenes().map(({ id }) => id);
    if (order.includes(scene.id)) {
      sceneOrder = order;
    }
    controls.heading.textContent = scene.name;
    dialog.setAttribute('aria-label', `Teleprompter, ${scene.name}`);
    setAvailable(controls.earlier, neighbour(-1) !== null);
    setAvailable(controls.later, neighbour(1) !== null);
  }

  // The plan can change while the dialog is open, and with it the words of the scene.
  function readSceneAgain(): void {
    const current = readScenes().find((candidate) => candidate.id === scene?.id);
    if (current === undefined) {
      return;
    }
    if (current.text === scene?.text) {
      scene = current;
    } else {
      showScene(current);
    }
  }

  // A save or a voice run can end while the dialog is open, and with it the length of the scene and
  // its saved words can change. The words that are being read, or were read just now, stay.
  function planChanged(): void {
    if (scene === null) {
      return;
    }
    if (phase === 'ready' || phase === 'countdown') {
      readSceneAgain();
    } else {
      const current = readScenes().find((candidate) => candidate.id === scene?.id);
      // A scene that is gone keeps what was known of it.
      scene = current === undefined ? scene : { ...current, text: scene.text };
    }
    showPlace();
    tell((listener) => listener.planChanged?.());
  }

  // Does `next` when the guard lets the teleprompter leave the scene: at once, or a little later.
  function leaveScene(wish: LeaveWish, next: () => void): void {
    latestWishNumber += 1;
    const wishNumber = latestWishNumber;
    const answer = guard?.mayLeave(wish) ?? true;
    if (typeof answer === 'boolean') {
      if (answer) {
        next();
      }
      return;
    }
    void answer.then((mayLeave) => {
      if (mayLeave && wishNumber === latestWishNumber && scene !== null) {
        next();
      }
    });
  }

  function goTo(step: -1 | 1): void {
    if (neighbour(step) === null) {
      return;
    }
    endRun('left');
    leaveScene('other_scene', () => {
      const target = neighbour(step);
      if (target !== null) {
        showScene(target);
      }
    });
  }

  // ── One run through the words ──────────────────────────────────────────────

  function startCountdown(resultBefore = ''): void {
    readSceneAgain();
    if (scene === null || !hasWords(scene) || guard?.mayStart(scene) === false) {
      return;
    }
    pauseSounds();
    if (controls.slot.contains(document.activeElement)) {
      // What is in the slot may be turned off during a run, and the keys would go with it.
      controls.main.focus();
    }
    const now = performance.now();
    // Where the person has put the words, or at the top after a run.
    const startsAtTop = phase === 'ended' || pace.isAtEnd(now);
    const position = startsAtTop ? 0 : pace.position(now);
    pace = makeReadingPace(wordCount, options.wordsPerMinute());
    pace.jumpTo(position, now);
    words.moveTo(position);
    earlierResult = resultBefore;
    countdownEndsAt = now + COUNTDOWN_SECONDS * 1000;
    isPrepared = false;
    setPhase('countdown');
  }

  function showCountdown(now: number): void {
    if (!isPrepared && countdownEndsAt - now <= PREPARE_MS) {
      isPrepared = true;
      // All of that time, also when the browser was late with this frame.
      countdownEndsAt = now + PREPARE_MS;
      if (scene === null || guard?.prepare(scene) === false) {
        cancelCountdown();
        return;
      }
    }
    const secondsLeft = Math.ceil((countdownEndsAt - now) / 1000);
    if (secondsLeft > 0) {
      notice.showCountdown(scene?.name ?? '', secondsLeft, earlierResult);
      return;
    }
    if (scene === null || guard?.begin(scene) === false) {
      cancelCountdown();
      return;
    }
    earlierResult = '';
    notice.hide();
    pace.run(now);
    setPhase('running');
    tell((listener) => scene !== null && listener.started?.(scene));
  }

  function backToReady(): void {
    notice.hide();
    setPhase('ready');
  }

  function cancelCountdown(): void {
    backToReady();
    if (earlierResult !== '') {
      // It has been on the screen for three seconds at most.
      notice.showResult('', earlierResult);
    }
  }

  function pause(): void {
    notice.hide();
    pace.pause(performance.now());
    setPhase('paused');
    tell((listener) => listener.paused?.());
  }

  function goOn(): void {
    pace.run(performance.now());
    setPhase('running');
    tell((listener) => listener.resumed?.());
  }

  // Does nothing unless the person is in the middle of the words.
  function endRun(end: RunEnd): void {
    const endedScene = scene;
    if (endedScene === null || (phase !== 'running' && phase !== 'after_words' && phase !== 'paused')) {
      return;
    }
    const now = performance.now();
    pace.pause(now);
    const spokenMs = pace.spokenMs(now);
    setPhase('ended');
    tell((listener) => listener.ended?.(endedScene, end, spokenMs));
    if (end === 'left') {
      notice.hide();
      return;
    }
    mainHeldUntil = now + HOLD_MAIN_MS;
    const result = resultSentence(spokenMs, endedScene.plannedSeconds, endedScene.text === endedScene.savedText);
    notice.showResult(endedScene.name, result);
    const goesOn = () => controls.goesOnByItself.checked && neighbour(1) !== null;
    if (end !== 'stopped' && goesOn()) {
      leaveScene('next_by_itself', () => goesOn() && goOnToNext(`${endedScene.name}: ${result}`));
    }
  }

  function goOnToNext(result: string): void {
    const next = neighbour(1);
    if (next !== null) {
      showScene(next);
      startCountdown(result);
      // Anew: with a recording, this comes a while after the run has ended.
      mainHeldUntil = performance.now() + HOLD_MAIN_MS;
    }
  }

  // Called while the words are moving, or stand still after the last one.
  function noticeLastWord(isAtEnd: boolean): void {
    if (phase === 'after_words' && !isAtEnd) {
      // The person has moved the words back.
      notice.hide();
      setPhase('running');
    } else if (phase === 'running' && isAtEnd) {
      const sentence = guard?.afterLastWord() ?? null;
      if (sentence === null) {
        endRun('last_word');
        return;
      }
      notice.showResult(scene?.name ?? '', sentence);
      setPhase('after_words');
    }
  }

  function pressMain(): void {
    const isHeld = (phase === 'ended' || phase === 'countdown') && performance.now() < mainHeldUntil;
    if (isHeld) {
      return;
    }
    const actions: Record<Phase, () => void> = {
      ready: startCountdown,
      countdown: cancelCountdown,
      running: pause,
      after_words: () => endRun('done'),
      paused: goOn,
      ended: startCountdown,
    };
    actions[phase]();
  }

  function tell(call: (listener: TeleprompterListener) => void): void {
    listeners.forEach(call);
  }

  // ── What happens all the time while the dialog is open ─────────────────────

  function onFrame(): void {
    // First, so that the words go on when a listener fails.
    nextFrame = requestAnimationFrame(onFrame);
    const now = performance.now();
    const placeByHand = words.placeByHand(now);
    if (placeByHand !== null) {
      pace.jumpTo(placeByHand.position, now);
      if (phase === 'ended' && placeByHand.hasMoved) {
        // The next run starts where the person has put the words.
        backToReady();
      }
    }
    if (phase === 'countdown') {
      showCountdown(now);
    } else if ((phase === 'running' || phase === 'after_words') && placeByHand === null) {
      words.moveTo(pace.position(now));
      noticeLastWord(pace.isAtEnd(now));
    }
    controls.showClock(pace.spokenMs(performance.now()), scene?.plannedSeconds ?? null);
  }

  // ── Keys ───────────────────────────────────────────────────────────────────

  const KEY_ACTIONS: Record<KeyAction, () => void> = {
    main: pressMain,
    faster: options.faster,
    slower: options.slower,
    earlier: () => goTo(-1),
    later: () => goTo(1),
  };

  function onKey(event: KeyboardEvent): void {
    if (!dialog.open) {
      return;
    }
    if (event.key === 'Escape') {
      // Left to the browser, it would close the dialog without asking.
      event.preventDefault();
      askToClose();
      return;
    }
    const hasModifier = event.ctrlKey || event.altKey || event.metaKey;
    const action = actionOfKey({ key: event.key, isRepeat: event.repeat, hasModifier }, focusedControl(event.target));
    if (action === null) {
      return;
    }
    // Space and the arrows would also scroll the words.
    event.preventDefault();
    if (action !== 'ignore') {
      KEY_ACTIONS[action]();
    }
  }

  // After a click on "+", a speaker expects Space to pause, not to press "+" again. So a mouse or a
  // finger leaves the focus on the main button, which deletes nothing: also when the button that was
  // clicked, such as "Throw it away", had put it somewhere else.
  function giveFocusToMain(event: MouseEvent): void {
    // A key that presses a button makes a click too, with no count.
    const isByPointer = event.detail > 0;
    const isOnButton = event.target instanceof Element && event.target.closest('button') !== null;
    if (isByPointer && isOnButton && dialog.open) {
      controls.main.focus();
    }
  }

  // ── Opening and closing ────────────────────────────────────────────────────

  function open(sceneId: string, newOpener: HTMLElement): void {
    const firstScene = readScenes().find((candidate) => candidate.id === sceneId);
    if (dialog.open || firstScene === undefined || !hasWords(firstScene)) {
      return;
    }
    pauseSounds();
    opener = newOpener;
    options.show(firstScene.wordsPerSecond);
    // Before the words are shown: the browser gives a closed dialog no place, so nothing could be
    // measured.
    dialog.showModal();
    showScene(firstScene);
    controls.main.focus();
    nextFrame = requestAnimationFrame(onFrame);
  }

  function askToClose(): void {
    endRun('left');
    leaveScene('close', () => dialog.close());
  }

  function onClose(): void {
    endRun('left');
    const mustStay = guard !== null && guard.mayLeave('close') !== true;
    if (mustStay) {
      // A browser can close a dialog without asking, for example after the back button of a phone.
      dialog.showModal();
      controls.main.focus();
      askToClose();
      return;
    }
    cancelAnimationFrame(nextFrame);
    backToReady();
    const lastSceneId = scene?.id ?? '';
    scene = null;
    // The plan may have lost the scene meanwhile, and the button with it.
    const focusPlace = opener?.checkVisibility() === true ? opener : findElement('status', HTMLElement);
    focusPlace.focus();
    tell((listener) => listener.closed?.(lastSceneId));
  }

  onClick(controls.main, pressMain);
  onClick(controls.done, () => endRun('done'));
  onClick(controls.earlier, KEY_ACTIONS.earlier);
  onClick(controls.later, KEY_ACTIONS.later);
  onClick(controls.close, askToClose);
  // After what the button itself does, because its own listener comes first.
  dialog.addEventListener('click', giveFocusToMain);
  // Not on the dialog: a browser that gives a clicked button no focus leaves it on the body. And
  // before every other listener: Escape also closes the inspector, unless it was used up here.
  document.addEventListener('keydown', onKey, { capture: true });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    askToClose();
  });
  dialog.addEventListener('close', onClose);
  // Nobody reads words in a tab that is not on the screen.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && (phase === 'running' || phase === 'after_words')) {
      pause();
    } else if (document.hidden && phase === 'countdown') {
      cancelCountdown();
    }
  });

  return {
    open,
    planChanged,
    slot: controls.slot,
    besideWords,
    listen: (listener) => void listeners.push(listener),
    setGuard: (newGuard) => (guard = newGuard),
    start: () => {
      if (phase === 'ready' || phase === 'ended') {
        startCountdown();
      }
    },
    stop: () => endRun('stopped'),
    hasNext: () => neighbour(1) !== null,
    goToNext: KEY_ACTIONS.later,
    focus: () => controls.main.focus(),
  };
}
