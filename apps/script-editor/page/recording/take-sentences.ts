// What the teleprompter says about the microphone, the camera and a take. Sentences only.
import type { Refusal } from '../../script-types.ts';
import { whyTooLarge } from './recording-formats.ts';
import { isWithCamera } from './take-flow.ts';
import type { FlowState, Problem, SavedTake, TakeEnd, TakeFace, TakeState } from './take-flow.ts';
import type { Phase } from './teleprompter-types.ts';
import type { Device } from './voice-recorder.ts';

// ── The microphone and the camera ────────────────────────────────────────────

export const GO_ON_SPEAKING = 'That was the last word. The recording goes on: press “Done” or Space when you have finished speaking.';

export function openButtonText(withCamera: boolean): string {
  return withCamera ? 'Open the camera and the microphone' : 'Open the microphone';
}

// What the person can do when nothing could be opened. The voice alone can still be recorded.
function howToGoOn(withCamera: boolean): string {
  const press = `press “${openButtonText(withCamera)}”`;
  return withCamera ? `${press}, or choose “Record my voice”, which needs no camera` : press;
}

export function cannotRecord(withCamera: boolean): string {
  const other = 'Open this page in a current Chrome, Edge, Firefox or Safari';
  return withCamera
    ? `This browser cannot record a picture with sound. ${other}, or choose “Record my voice”, which needs no camera.`
    : `This browser cannot record sound, so here you can only practise. ${other}.`;
}

export function lostSentence(lost: Device, withCamera: boolean): string {
  const what = lost === 'camera' ? 'No more picture comes from the camera' : 'No more sound comes from the microphone';
  return `${what}: it was unplugged, or the browser may no longer use it. Connect or allow it, then ${howToGoOn(withCamera)}.`;
}

// The names are those that getUserMedia is defined to use. The browser does not say which of the two
// devices is meant.
const OPENING_PROBLEMS: ReadonlyMap<string, { sound: string; picture: string }> = new Map([
  ['NotAllowedError', {
    sound: 'The browser may not use the microphone. Allow it for this page with the sign beside the address, or in the browser’s settings for this site. On a Mac, the browser itself also needs permission: System Settings, Privacy & Security, Microphone. Then',
    picture: 'The browser may not use the camera or the microphone. Allow both for this page with the sign beside the address, or in the browser’s settings for this site. On a Mac, the browser itself also needs permission: System Settings, Privacy & Security, Camera and Microphone. Then',
  }],
  ['NotFoundError', {
    sound: 'No microphone was found. Connect one, then',
    picture: 'No camera or no microphone was found. Connect what is missing, then',
  }],
  ['NotReadableError', {
    sound: 'The microphone cannot be opened. Perhaps another program is using it: end that, then',
    picture: 'The camera or the microphone cannot be opened. Perhaps another program is using it, such as a video call: end that, then',
  }],
]);

// For a device that is there but does not start. The lists are filled then too.
function chooseAnother(withCamera: boolean): string {
  return `If you have another ${withCamera ? 'camera or microphone' : 'microphone'}, you can choose that one from its list instead.`;
}

function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

export function openingProblem(error: unknown, withCamera: boolean): string {
  const name = nameOf(error);
  const known = OPENING_PROBLEMS.get(name);
  if (known !== undefined) {
    const sentence = `${withCamera ? known.picture : known.sound} ${howToGoOn(withCamera)}.`;
    return name === 'NotReadableError' ? `${sentence} ${chooseAnother(withCamera)}` : sentence;
  }
  const what = withCamera ? 'The camera and the microphone' : 'The microphone';
  return `${what} could not be opened (${name}). To try again, ${howToGoOn(withCamera)}. ${chooseAnother(withCamera)}`;
}

export function cannotStart(error: unknown, withCamera: boolean): string {
  return `The browser could not start the recording (${nameOf(error)}), so nothing was recorded. To try again, ${howToGoOn(withCamera)}.`;
}

// ── Before and during a recording ────────────────────────────────────────────

// Of a scene of the plan, or null when the plan no longer has it.
export function whyNotRecorded(scene: { isSaved: boolean; canRecord: boolean } | null): string | null {
  if (scene === null) {
    return 'The plan no longer has this scene, so it cannot be recorded.';
  }
  if (!scene.isSaved) {
    return 'These words are not saved, and a recording belongs to the saved words. Close the teleprompter and save first. Until then you can practise.';
  }
  return scene.canRecord ? null : 'This scene cannot be recorded, because its id in plan.json cannot be the name of a file. You can practise it.';
}

function savingSentence(withCamera: boolean, isClosing: boolean): string {
  const saving = withCamera ? 'Saving the recording and making the video of your take… After a long take this lasts half a minute or more.' : 'Saving the recording…';
  return isClosing ? `${saving} The teleprompter closes when the take is saved.` : saving;
}

function releasedSentence(withCamera: boolean, take: TakeState): string {
  const areOff = withCamera ? 'The camera and the microphone are off.' : 'The microphone is off.';
  // The button is turned off as long as a take waits to be saved.
  return take.kind === 'unsaved' ? areOff : `${areOff} To record, press “${openButtonText(withCamera)}”.`;
}

// `isClosing`: the person wants to close the teleprompter, which waits for the take.
// The signs in front are there so that a recording is not shown by colour alone.
export function statusSentence(state: FlowState, phase: Phase, whyNot: string | null, isClosing: boolean): string {
  const { microphone, take } = state;
  const withCamera = isWithCamera(state);
  if (take.kind === 'recording') {
    return phase === 'paused' ? '❚❚ Paused: nothing is being recorded' : '● Recording';
  }
  if (take.kind === 'saving') {
    return savingSentence(withCamera, isClosing);
  }
  if (take.kind === 'using') {
    return `Take ${take.saved.number} is saved. Putting it in use…`;
  }
  if (microphone.kind === 'on' && take.kind === 'unsaved') {
    // What has to be done first stands below.
    return '';
  }
  switch (microphone.kind) {
    case 'off':
      return '';
    case 'asking':
      return withCamera ? 'Opening the camera and the microphone. If the browser asks, allow both.' : 'Opening the microphone. If the browser asks, allow it.';
    case 'failed':
      return microphone.problem;
    case 'released':
      return releasedSentence(withCamera, take);
    case 'on':
      return whyNot ?? `${withCamera ? 'The camera and the microphone are on' : 'The microphone is on'}. The recording begins just before the words begin to move.`;
  }
}

// ── After a recording ────────────────────────────────────────────────────────

// Why the recording is not saved. It is still only on the page.
export function saveProblem(refusal: Refusal): Problem {
  switch (refusal.reason) {
    case 'busy':
      return { lines: ['The editor is busy with something else, such as making a voice or the video file. The recording waits here. When that has ended, press “Try again”.'], remedy: 'try_again' };
    case 'conflict':
      return { lines: ['plan.json has changed since this page read it. Load the current plan first; the text you have typed stays on the page.'], remedy: 'load_plan' };
    case 'refused':
    case 'no_answer':
      return { lines: refusal.messages, remedy: 'try_again' };
  }
}

// Why the take is not used. It is saved, so there is nothing to lose any more.
export function useProblem(refusal: Refusal): Problem {
  switch (refusal.reason) {
    case 'busy':
      return { lines: ['The editor is busy with something else, such as making a voice or the video file. When that has ended, press “Use this take”.'], remedy: 'try_again' };
    case 'conflict':
      return { lines: ['plan.json has changed since this page read it. To load the current plan and use the take, press “Use this take”; the text you have typed stays on the page.'], remedy: 'load_plan' };
    case 'no_answer':
      return { lines: ['The editor does not answer. Was it ended in the terminal? Start it there again with the same port, then press “Use this take”.'], remedy: 'try_again' };
    case 'refused':
      return { lines: refusal.messages, remedy: 'try_again' };
  }
}

export const SCENE_IS_GONE: Problem = {
  lines: ['The plan no longer has this scene, so the recording cannot be saved in the job folder. Download it if you want to keep it.'],
  remedy: 'only_download',
};

// Null when the recording can be sent.
export function tooLargeProblem({ size }: { size: number }, hasPicture: boolean): Problem | null {
  const reason = whyTooLarge(size, hasPicture);
  return reason === null ? null : { lines: [reason], remedy: 'only_download' };
}

// The times are those after which server-calls.ts gives up.
const SAVE_IS_SLOW = 'The editor has not answered yet. To be safe, you can download the recording now. If no answer comes within five minutes, you can try again.';
const PICTURE_IS_SLOW = 'This is normal: the video of a take takes a while to make. The recording is still on this page too, and you can download it if you like. If no answer comes within eleven minutes, you can try again.';

const REASONS_NOT_USED: Record<TakeEnd, string> = {
  done: 'because it was not asked for',
  left: 'because it was broken off',
  limit: 'because it reached the longest time a scene can have and ended by itself',
  lost: 'because the microphone stopped',
  camera_lost: 'because the camera stopped',
  cut_short: 'because the browser did not finish the recording and the end may be missing',
};

function reasonNotUsed({ end, isSilent, isForTheseWords }: SavedTake): string {
  if (isSilent) {
    return 'because no sound, or hardly any, arrived from the microphone';
  }
  return isForTheseWords ? REASONS_NOT_USED[end] : 'because the plan has other words for this scene now';
}

const FACE_WORDS: Record<TakeFace, string> = { none: '', shown: ', with your face', not_shown: ', but without your face' };

// Empty when there is nothing to say.
export function takeSentence(take: TakeState, withCamera = false): string {
  if (take.kind === 'nothing_kept') {
    const sentences = {
      thrown_away: 'The recording was thrown away.',
      too_short: 'That lasted less than half a second, so nothing was kept.',
      empty: 'The browser gave no sound, so there is nothing to keep. Record the scene again.',
    };
    return sentences[take.why];
  }
  if (take.kind === 'saving' && take.isSlow) {
    return withCamera ? PICTURE_IS_SLOW : SAVE_IS_SLOW;
  }
  if (take.kind !== 'saved') {
    return '';
  }
  const { saved, use, problem } = take;
  if (use === 'used') {
    const earlier = saved.number > 1 ? ' Earlier takes are kept.' : '';
    return `Take ${saved.number} saved and used${FACE_WORDS[saved.face]}.${earlier}`;
  }
  if (problem !== null) {
    return `Take ${saved.number} is saved, but it could not be put in use.`;
  }
  return `Take ${saved.number} saved, but not used, ${reasonNotUsed(saved)}. The scene keeps the audio it had.`;
}
