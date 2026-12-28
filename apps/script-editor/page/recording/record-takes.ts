// Records takes in the teleprompter. It joins the parts: the teleprompter says when the words move,
// voice-recorder.ts has the microphone and the camera, take-flow.ts knows what may follow what, recorder-panel.ts
// shows it, and take-saver.ts brings the take to the server.
//
// Until the server has a recording it is only here, in `recorded`. As long as that is so, this file
// lets the teleprompter neither close nor go on, and the browser asks before the page is left.
import { makeFacePreview } from './face-preview.ts';
import { makeRecorderPanel } from './recorder-panel.ts';
import { makeRememberedDevices } from './remembered-devices.ts';
import { makeSilenceWatch, makeTakeClock, QUIETEST_VOICE, secondsLeft, TAKE_LIMITS } from './take-clock.ts';
import { FIRST_STATE, isBusy, isWithCamera, mayGoOnByItself, mayRecord, nextState, takeIsAtRisk } from './take-flow.ts';
import type { FlowEvent, FlowState } from './take-flow.ts';
import { makeTakeSaver } from './take-saver.ts';
import type { RecordedTake, TakeRecorderHost } from './take-saver.ts';
import { cannotRecord, cannotStart, GO_ON_SPEAKING, lostSentence, openingProblem, takeSentence, whyNotRecorded } from './take-sentences.ts';
import type { LeaveWish, Phase, RunEnd, Teleprompter, TeleprompterScene } from './teleprompter-types.ts';
import { browserCanRecord, listDevices, makeVoiceRecorder } from './voice-recorder.ts';
import type { Device, Recording } from './voice-recorder.ts';

const LOOK_AT_CLOCK_MS = 200;
const PATIENCE_WITH_SILENCE_MS = 4_000;

function download({ content, extension }: Recording, sceneId: string): void {
  const address = URL.createObjectURL(content);
  const link = document.createElement('a');
  link.href = address;
  link.download = `${sceneId}-recording.${extension}`;
  link.click();
  // The browser has begun to read it by then.
  setTimeout(() => URL.revokeObjectURL(address), 60_000);
}

export function recordTakes(teleprompter: Teleprompter, host: TakeRecorderHost, limits = TAKE_LIMITS): void {
  const recorder = makeVoiceRecorder(loseDevice);
  const remembered = makeRememberedDevices(() => window.localStorage);
  const saver = makeTakeSaver(host, happen);
  const panel = makeRecorderPanel(
    { practise, record: openDevices, chooseDevice: remembered.write, tryAgain, download: downloadTake, throwAway, useSaved, recordAgain: teleprompter.start, goToNext: teleprompter.goToNext },
    teleprompter.focus,
  );
  const preview = makeFacePreview();
  teleprompter.slot.append(panel.root);
  teleprompter.besideWords.append(preview.root);

  let state: FlowState = FIRST_STATE;
  let phase: Phase = 'ready';
  let shownSceneId = '';
  let recorded: RecordedTake | null = null;
  // The recorder begins before the words move. Until they do, there is no take: a countdown that is
  // cancelled leaves nothing behind.
  let isWarmingUp = false;
  let clock = makeTakeClock();
  let clockTimer: number | undefined;
  // The highest point of the sound wave since the recording began.
  let highestLevel = 0;
  // Saving a take or putting it in use, while that is going on.
  let inProgress: Promise<void> | null = null;
  // The person wants to close the teleprompter, which waits for the take.
  let isClosing = false;
  // The recorder is about to hand over the recording, and needs the devices until then.
  let isEndingRecording = false;

  function show(): void {
    preview.show(state.microphone.kind === 'on' ? recorder.picture() : null);
    const whyNot = whyNotRecorded(host.sceneToRecord(shownSceneId));
    panel.show({ state, phase, whyNot, sceneId: shownSceneId, hasNext: teleprompter.hasNext(), isClosing });
  }

  function happen(event: FlowEvent): void {
    state = nextState(state, event);
    show();
  }

  // ── The microphone and the camera ──────────────────────────────────────────

  // Whatever is on goes off first, so the camera does not stay on for a recording of the voice alone.
  async function openDevices(withCamera: boolean): Promise<void> {
    recorder.close();
    happen({ kind: 'microphone_asked', withCamera });
    if (!browserCanRecord(withCamera)) {
      happen({ kind: 'microphone_failed', problem: cannotRecord(withCamera) });
      return;
    }
    // Not what the lists show: when the chosen device is not connected, that is another one, and the
    // chosen one is to be used again as soon as it is back.
    const opened = await recorder.open({ microphoneId: remembered.read('microphone'), withCamera, cameraId: remembered.read('camera') });
    if (opened === null) {
      // The person has gone back to practising, or has chosen another device meanwhile.
      return;
    }
    if (!opened.ok) {
      happen({ kind: 'microphone_failed', problem: openingProblem(opened.error, withCamera) });
      // So that another one can be chosen. The one that does not start is remembered, and would be
      // asked for again and again.
      await showDevices();
      return;
    }
    happen({ kind: 'microphone_opened' });
    if (panel.root.contains(document.activeElement)) {
      // The choice is made. On "Start" the arrow keys change the speed again, and not the choice.
      teleprompter.focus();
    }
    followLevel();
    await showDevices();
  }

  async function showDevices(): Promise<void> {
    const { microphone } = state;
    if (microphone.kind !== 'on' && microphone.kind !== 'failed') {
      return;
    }
    const { microphones, cameras } = await listDevices();
    if (state.microphone !== microphone) {
      // Turned off, or opened anew, meanwhile.
      return;
    }
    const isOn = microphone.kind === 'on';
    // After a failure nothing is in use, and the lists show what was asked for.
    panel.showDevices('microphone', microphones, isOn ? recorder.microphoneId() : remembered.read('microphone'));
    if (microphone.withCamera) {
      // Without a camera its list is not on the screen, and the last choice stays in it.
      panel.showDevices('camera', cameras, isOn ? recorder.cameraId() : remembered.read('camera'));
    }
  }

  function followLevel(): void {
    const isSilent = makeSilenceWatch(PATIENCE_WITH_SILENCE_MS);
    let wasHeard = false;
    function onFrame(): void {
      const level = recorder.level();
      if (state.microphone.kind !== 'on') {
        return;
      }
      wasHeard ||= level >= QUIETEST_VOICE;
      if (phase !== 'paused') {
        // What is said during a pause is not in the recording.
        highestLevel = Math.max(highestLevel, level);
      }
      // A person who has been heard once may be silent until the recording begins.
      const shouldSpeak = !wasHeard || (state.take.kind === 'recording' && phase !== 'paused');
      panel.showLevel(level, isSilent(shouldSpeak ? level : 1, performance.now()));
      requestAnimationFrame(onFrame);
    }
    requestAnimationFrame(onFrame);
  }

  function practise(): void {
    recorder.close();
    happen({ kind: 'practice_chosen' });
  }

  // Saving can last minutes, and the light of the camera must not stay on for that.
  function releaseDevices(): void {
    recorder.close();
    happen({ kind: 'devices_released' });
  }

  function loseDevice(lost: Device): void {
    if (state.microphone.kind !== 'on') {
      return;
    }
    happen({ kind: 'microphone_failed', problem: lostSentence(lost, isWithCamera(state)) });
    endTake(lost === 'camera' ? 'camera_lost' : 'lost');
    recorder.close();
  }

  // ── Recording ──────────────────────────────────────────────────────────────

  function mayStart(scene: TeleprompterScene): boolean {
    if (state.microphone.kind === 'off') {
      // Practice.
      return true;
    }
    const isAllowed = mayRecord(state) && whyNotRecorded(host.sceneToRecord(scene.id)) === null;
    if (!isAllowed) {
      panel.callAttention();
    }
    return isAllowed;
  }

  // Just before the words begin to move.
  function prepare(scene: TeleprompterScene): boolean {
    if (state.microphone.kind === 'off') {
      return true;
    }
    const planScene = host.sceneToRecord(scene.id);
    if (!mayStart(scene) || planScene === null) {
      return false;
    }
    try {
      recorder.start();
    } catch (error) {
      recorder.close();
      happen({ kind: 'microphone_failed', problem: cannotStart(error, isWithCamera(state)) });
      return false;
    }
    recorded = { id: crypto.randomUUID(), scene, wordsSha256: planScene.wordsSha256, end: 'done', isSilent: false, recording: null };
    highestLevel = 0;
    isWarmingUp = true;
    clock = makeTakeClock();
    clock.run(performance.now());
    return true;
  }

  function begin(scene: TeleprompterScene): boolean {
    if (state.microphone.kind === 'off') {
      return true;
    }
    // Other words in the plan end the countdown. If they ever did not, the take would be kept for
    // words that nobody has read, so it is looked at once more.
    const isForTheseWords = recorded?.wordsSha256 === host.sceneToRecord(scene.id)?.wordsSha256;
    if (!isWarmingUp || !isForTheseWords || !mayStart(scene)) {
      return false;
    }
    isWarmingUp = false;
    clockTimer = window.setInterval(lookAtClock, LOOK_AT_CLOCK_MS);
    happen({ kind: 'recording_began' });
    return true;
  }

  function stopWarmingUp(): void {
    if (isWarmingUp) {
      isWarmingUp = false;
      recorder.discard();
      recorded = null;
    }
  }

  function lookAtClock(): void {
    const left = secondsLeft(clock.ms(performance.now()), limits);
    panel.showSecondsLeft(left);
    if (left === 0) {
      endTake('limit');
    }
  }

  // Ends a take that the person has not ended.
  function endTake(end: 'left' | 'limit' | 'lost' | 'camera_lost'): void {
    if (state.take.kind === 'recording' && recorded !== null) {
      recorded.end = end;
      teleprompter.stop();
    }
  }

  function onRunEnded(runEnd: RunEnd, spokenMs: number): void {
    if (state.take.kind !== 'recording' || recorded === null) {
      return;
    }
    clearInterval(clockTimer);
    panel.showSecondsLeft(null);
    clock.pause(performance.now());
    if (runEnd === 'left') {
      recorded.end = 'left';
    }
    happen({ kind: 'recording_stopped' });
    follow(finishTake(recorded, spokenMs));
  }

  // ── Saving and using ───────────────────────────────────────────────────────

  function follow(work: Promise<void>): void {
    const followed = work.catch((error: unknown) => {
      console.error(error);
      const problem = { lines: ['The page failed because of an error in this program. Download the recording, so that it is not lost.'], remedy: 'try_again' as const };
      happen({ kind: 'save_failed', problem });
      happen({ kind: 'use_failed', problem });
    });
    const thisWork = followed.then(() => {
      if (inProgress === thisWork) {
        inProgress = null;
      }
    });
    inProgress = thisWork;
  }

  async function endRecording(): Promise<{ recording: Recording; isWhole: boolean }> {
    isEndingRecording = true;
    try {
      return await recorder.stop(limits.tailMs);
    } finally {
      isEndingRecording = false;
      if (isClosing) {
        releaseDevices();
      }
    }
  }

  async function finishTake(take: RecordedTake, spokenMs: number): Promise<void> {
    const { recording, isWhole } = await endRecording();
    take.recording = recording;
    take.isSilent = highestLevel < QUIETEST_VOICE;
    if (!isWhole && take.end === 'done') {
      take.end = 'cut_short';
    }
    if (recording.content.size === 0) {
      happen({ kind: 'nothing_recorded', why: 'empty' });
    } else if (spokenMs < limits.shortestMs) {
      happen({ kind: 'nothing_recorded', why: 'too_short' });
    } else {
      await saver.save(take, recording);
    }
  }

  // ── What the person can do after a take ────────────────────────────────────

  function tryAgain(): void {
    const { take } = state;
    const takeToSave = recorded;
    if (take.kind === 'unsaved' && takeToSave !== null) {
      happen({ kind: 'save_began' });
      follow(saver.saveAgain(takeToSave, take.problem));
    }
  }

  function useSaved(): void {
    const { take } = state;
    if (take.kind === 'saved') {
      happen({ kind: 'use_began' });
      follow(saver.useAgain(take.saved, take.problem));
    }
  }

  function downloadTake(): void {
    if (recorded !== null && recorded.recording !== null) {
      download(recorded.recording, recorded.scene.id);
    }
  }

  function throwAway(): void {
    happen({ kind: 'thrown_away' });
    recorded = null;
  }

  // ── The teleprompter ───────────────────────────────────────────────────────

  function mayLeave(wish: LeaveWish): boolean | Promise<boolean> {
    isClosing = wish === 'close';
    if (isClosing && !isEndingRecording) {
      releaseDevices();
    }
    show();
    function answer(): boolean {
      // Either it closes now, or it stays open because the take could not be saved.
      isClosing = false;
      show();
      if (takeIsAtRisk(state)) {
        panel.callAttention();
      }
      return wish === 'next_by_itself' ? mayGoOnByItself(state) : !takeIsAtRisk(state);
    }
    return inProgress === null ? answer() : inProgress.then(answer);
  }

  function onClosed(): void {
    const { take } = state;
    const sentence = takeSentence(take);
    if (sentence !== '') {
      host.say(take.kind === 'saved' ? `${take.saved.sceneName}: ${sentence}` : sentence);
    }
    practise();
  }

  teleprompter.setGuard({
    mayStart,
    prepare,
    begin,
    afterLastWord: () => (state.take.kind === 'recording' ? GO_ON_SPEAKING : null),
    mayLeave,
  });
  teleprompter.listen({
    shown: (scene) => {
      shownSceneId = scene.id;
      show();
    },
    phaseChanged: (newPhase) => {
      phase = newPhase;
      if (newPhase === 'ready') {
        stopWarmingUp();
      }
      show();
    },
    planChanged: show,
    paused: () => {
      recorder.pause();
      clock.pause(performance.now());
    },
    resumed: () => {
      recorder.resume();
      clock.run(performance.now());
    },
    ended: (_scene, end, spokenMs) => onRunEnded(end, spokenMs),
    closed: onClosed,
  });
  window.addEventListener('beforeunload', (event) => {
    if (takeIsAtRisk(state)) {
      event.preventDefault();
    }
  });
  // The browser may keep the page to come back to it; its camera must not stay on meanwhile, and the
  // page must not say then that it is on.
  window.addEventListener('pagehide', () => {
    // While its devices are on: a take cannot end without them.
    endTake('left');
    if (takeIsAtRisk(state) || isBusy(state)) {
      releaseDevices();
    } else {
      practise();
    }
  });
  if (browserCanRecord(false)) {
    navigator.mediaDevices.addEventListener('devicechange', () => void showDevices());
  }
}
