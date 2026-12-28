// Which state follows which event while a take is recorded, saved and used. No browser objects: the
// microphone is in voice-recorder.ts, and record-takes.ts joins the two.
//
// `microphone` is the microphone alone or together with the camera: they open, fail and close as one.
// It and the take are kept apart, because each has its own life: when a device is unplugged,
// the take that was being recorded still has to be saved.
export interface Problem {
  lines: string[];
  // 'load_plan': plan.json is another plan now; it has to be loaded before the next try.
  // 'only_download': no other try can succeed.
  remedy: 'try_again' | 'load_plan' | 'only_download';
}

// 'done': the person said so. 'left': they closed the teleprompter or went to another scene. 'limit':
// the longest take there can be. 'lost': no more sound came from the microphone. 'camera_lost': no
// more picture came from the camera. 'cut_short': the person said so, but the browser did not hand
// over the end.
export type TakeEnd = 'done' | 'left' | 'limit' | 'lost' | 'camera_lost' | 'cut_short';

// Whether the video shows the face of a take. 'none': it was recorded without a camera.
export type TakeFace = 'none' | 'shown' | 'not_shown';

export interface SavedTake {
  number: number;
  sceneId: string;
  sceneName: string;
  // Where it can be heard. Null when its file is gone already.
  url: string | null;
  end: TakeEnd;
  // No sound reached the page during the whole take, as with a microphone that is switched off.
  isSilent: boolean;
  // False when the plan got other words for the scene while the take was made.
  isForTheseWords: boolean;
  // 'not_shown' until the take is in use.
  face: TakeFace;
  // Where its picture can be seen. Null when it has none.
  videoUrl: string | null;
  notes: string[];
}

type Microphone =
  | { kind: 'off' }
  | { kind: 'asking'; withCamera: boolean }
  | { kind: 'on'; withCamera: boolean }
  // Turned off because the person wanted to close the teleprompter. It is not 'off', which means
  // practice: "Record again" must not run through the words without recording them.
  | { kind: 'released'; withCamera: boolean }
  | { kind: 'failed'; withCamera: boolean; problem: string };

export type TakeState =
  | { kind: 'none' }
  | { kind: 'recording' }
  // Until the server has it, the recording is only in the memory of the page.
  // 'isSlow': the editor has not answered for a while.
  | { kind: 'saving'; isSlow: boolean }
  | { kind: 'unsaved'; problem: Problem }
  // From here on the take is a file of the job folder.
  | { kind: 'using'; saved: SavedTake }
  | { kind: 'saved'; saved: SavedTake; use: 'used' | 'not_used'; problem: Problem | null }
  | { kind: 'nothing_kept'; why: 'thrown_away' | 'too_short' | 'empty' };

export interface FlowState {
  microphone: Microphone;
  take: TakeState;
}

export type FlowEvent =
  | { kind: 'microphone_asked'; withCamera: boolean }
  | { kind: 'microphone_opened' }
  | { kind: 'microphone_failed'; problem: string }
  | { kind: 'devices_released' }
  | { kind: 'practice_chosen' }
  | { kind: 'recording_began' }
  | { kind: 'recording_stopped' }
  | { kind: 'nothing_recorded'; why: 'too_short' | 'empty' }
  | { kind: 'save_began' }
  | { kind: 'save_is_slow' }
  | { kind: 'save_failed'; problem: Problem }
  | { kind: 'saved'; saved: SavedTake }
  | { kind: 'use_began' }
  | { kind: 'use_failed'; problem: Problem }
  | { kind: 'used'; face: TakeFace; notes: string[] }
  | { kind: 'thrown_away' };

export const FIRST_STATE: FlowState = { microphone: { kind: 'off' }, take: { kind: 'none' } };

// ── Questions about a state ──────────────────────────────────────────────────

// Whether the recording would be lost with the page.
export function takeIsAtRisk({ take }: FlowState): boolean {
  return take.kind === 'recording' || take.kind === 'saving' || take.kind === 'unsaved';
}

// Whether an answer of the server is on its way.
export function isBusy({ take }: FlowState): boolean {
  return take.kind === 'saving' || take.kind === 'using';
}

// Whether the person has chosen to record the face too.
export function isWithCamera({ microphone }: FlowState): boolean {
  return microphone.kind !== 'off' && microphone.withCamera;
}

export function mayRecord(state: FlowState): boolean {
  return state.microphone.kind === 'on' && !takeIsAtRisk(state) && !isBusy(state);
}

// The newest take is nearly always the wanted one, but not one that may be worse than what the scene
// has: the person decides about that.
export function mayUseByItself({ end, isSilent, isForTheseWords }: Pick<SavedTake, 'end' | 'isSilent' | 'isForTheseWords'>): boolean {
  return end === 'done' && !isSilent && isForTheseWords;
}

// Whether the teleprompter may begin the next scene without being asked. Anything that the person
// should see first stops it.
export function mayGoOnByItself({ take }: FlowState): boolean {
  return take.kind === 'none' || (take.kind === 'saved' && take.use === 'used' && take.saved.face !== 'not_shown');
}

// ── From one state to the next ───────────────────────────────────────────────

function nextMicrophone(state: FlowState, event: FlowEvent): Microphone {
  const { microphone } = state;
  switch (event.kind) {
    case 'microphone_asked':
      return { kind: 'asking', withCamera: event.withCamera };
    case 'microphone_opened':
      return microphone.kind === 'asking' ? { kind: 'on', withCamera: microphone.withCamera } : microphone;
    case 'microphone_failed':
      return microphone.kind === 'off' ? microphone : { kind: 'failed', withCamera: microphone.withCamera, problem: event.problem };
    case 'devices_released':
      return microphone.kind === 'off' ? microphone : { kind: 'released', withCamera: microphone.withCamera };
    case 'practice_chosen':
      return takeIsAtRisk(state) || isBusy(state) ? microphone : { kind: 'off' };
    default:
      return microphone;
  }
}

function usedTake(saved: SavedTake, { face, notes }: Extract<FlowEvent, { kind: 'used' }>): SavedTake {
  return { ...saved, face, notes: [...saved.notes, ...notes] };
}

function nextTake(state: FlowState, event: FlowEvent): TakeState {
  const { take } = state;
  switch (event.kind) {
    case 'practice_chosen':
      return takeIsAtRisk(state) || isBusy(state) ? take : { kind: 'none' };
    case 'recording_began':
      return mayRecord(state) ? { kind: 'recording' } : take;
    case 'recording_stopped':
      return take.kind === 'recording' ? { kind: 'saving', isSlow: false } : take;
    case 'nothing_recorded':
      return take.kind === 'saving' ? { kind: 'nothing_kept', why: event.why } : take;
    case 'save_began':
      return take.kind === 'unsaved' ? { kind: 'saving', isSlow: false } : take;
    case 'save_is_slow':
      return take.kind === 'saving' ? { kind: 'saving', isSlow: true } : take;
    case 'save_failed':
      return take.kind === 'saving' ? { kind: 'unsaved', problem: event.problem } : take;
    case 'saved':
      return take.kind === 'saving' ? { kind: 'saved', saved: event.saved, use: 'not_used', problem: null } : take;
    case 'use_began':
      return take.kind === 'saved' ? { kind: 'using', saved: take.saved } : take;
    case 'use_failed':
      return take.kind === 'using' ? { kind: 'saved', saved: take.saved, use: 'not_used', problem: event.problem } : take;
    case 'used':
      return take.kind === 'using' ? { kind: 'saved', saved: usedTake(take.saved, event), use: 'used', problem: null } : take;
    case 'thrown_away':
      return take.kind === 'unsaved' ? { kind: 'nothing_kept', why: 'thrown_away' } : take;
    default:
      return take;
  }
}

// An event that does not fit, such as an answer that comes too late, gives the same state back.
export function nextState(state: FlowState, event: FlowEvent): FlowState {
  const microphone = nextMicrophone(state, event);
  const take = nextTake(state, event);
  const isSame = microphone === state.microphone && take === state.take;
  return isSame ? state : { microphone, take };
}
