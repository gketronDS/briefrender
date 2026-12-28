// What the teleprompter says about the microphone and about a take. Sentences only.
import type { Refusal } from '../../script-types.ts';
import type { FlowState, Problem, SavedTake, TakeEnd, TakeState } from './take-flow.ts';
import type { Phase } from './teleprompter-types.ts';

// ── The microphone ───────────────────────────────────────────────────────────

export const CANNOT_RECORD = 'This browser cannot record sound, so here you can only practise. Open this page in a current Chrome, Edge, Firefox or Safari.';
export const MICROPHONE_LOST = 'No more sound comes from the microphone: it was unplugged, or the browser may no longer use it. Connect or allow it, then press “Open the microphone”.';
export const GO_ON_SPEAKING = 'That was the last word. The recording goes on: press “Done” or Space when you have finished speaking.';

// The names are those that getUserMedia is defined to use.
const MICROPHONE_PROBLEMS: ReadonlyMap<string, string> = new Map([
  ['NotAllowedError', 'The browser may not use the microphone. Allow it for this page with the sign beside the address, or in the browser’s settings for this site. On a Mac, the browser itself also needs permission: System Settings, Privacy & Security, Microphone. Then press “Open the microphone”.'],
  ['NotFoundError', 'No microphone was found. Connect one, then press “Open the microphone”.'],
  ['NotReadableError', 'The microphone cannot be opened. Perhaps another program is using it: end that, then press “Open the microphone”. Or choose another microphone, if you have one.'],
]);

export function microphoneProblem(error: unknown): string {
  const name = error instanceof Error ? error.name : 'unknown error';
  return MICROPHONE_PROBLEMS.get(name) ?? `The microphone could not be opened (${name}). Press “Open the microphone” to try again.`;
}

export function cannotStart(error: unknown): string {
  const name = error instanceof Error ? error.name : 'unknown error';
  return `The browser could not start the recording (${name}), so nothing was recorded. Press “Open the microphone” to try again.`;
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

// The signs in front are there so that a recording is not shown by colour alone.
export function statusSentence({ microphone, take }: FlowState, phase: Phase, whyNot: string | null): string {
  if (take.kind === 'recording') {
    return phase === 'paused' ? '❚❚ Paused: nothing is being recorded' : '● Recording';
  }
  if (take.kind === 'saving') {
    return 'Saving the recording…';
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
      return 'Opening the microphone. If the browser asks, allow it.';
    case 'failed':
      return microphone.problem;
    case 'on':
      return whyNot ?? 'The microphone is on. The recording begins just before the words begin to move.';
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
const SAVE_IS_SLOW = 'The editor has not answered yet. To be safe, you can download the recording now. If no answer comes within four minutes, you can try again.';

const REASONS_NOT_USED: Record<TakeEnd, string> = {
  done: 'because it was not asked for',
  left: 'because it was broken off',
  limit: 'because it reached the longest time a scene can have and ended by itself',
  lost: 'because the microphone stopped',
  cut_short: 'because the browser did not finish the recording and the end may be missing',
};

function reasonNotUsed({ end, isSilent, isForTheseWords }: SavedTake): string {
  if (isSilent) {
    return 'because no sound, or hardly any, arrived from the microphone';
  }
  return isForTheseWords ? REASONS_NOT_USED[end] : 'because the plan has other words for this scene now';
}

// Empty when there is nothing to say.
export function takeSentence(take: TakeState): string {
  if (take.kind === 'nothing_kept') {
    const sentences = {
      thrown_away: 'The recording was thrown away.',
      too_short: 'That lasted less than half a second, so nothing was kept.',
      empty: 'The browser gave no sound, so there is nothing to keep. Record the scene again.',
    };
    return sentences[take.why];
  }
  if (take.kind === 'saving' && take.isSlow) {
    return SAVE_IS_SLOW;
  }
  if (take.kind !== 'saved') {
    return '';
  }
  const { saved, use, problem } = take;
  if (use === 'used') {
    const earlier = saved.number > 1 ? ' Earlier takes are kept.' : '';
    return `Take ${saved.number} saved and used.${earlier}`;
  }
  if (problem !== null) {
    return `Take ${saved.number} is saved, but it could not be put in use.`;
  }
  return `Take ${saved.number} saved, but not used, ${reasonNotUsed(saved)}. The scene keeps the audio it had.`;
}
