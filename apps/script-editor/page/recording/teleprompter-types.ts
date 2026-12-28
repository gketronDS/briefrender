// What the teleprompter is given, what it tells a recorder, and what it asks one. Types only.
export interface TeleprompterScene {
  id: string;
  // Such as 'Scene 2'.
  name: string;
  // What stands in the text box.
  text: string;
  // The words in plan.json, which the plan's length was made for.
  savedText: string;
  // Null when the plan has no usable length for the scene.
  plannedSeconds: number | null;
  // The pace of the plan.
  wordsPerSecond: number;
}

// 'last_word': the words are over. 'done': the person pressed Done. 'left': the person closed the
// teleprompter or went to another scene in the middle. 'stopped': by `stop`, not by the person.
export type RunEnd = 'last_word' | 'done' | 'left' | 'stopped';

// 'after_words': the words are over, but the person may still be speaking; see `afterLastWord`.
export type Phase = 'ready' | 'countdown' | 'running' | 'after_words' | 'paused' | 'ended';

// Every `started` is followed by exactly one `ended`, and that comes before `closed`.
export interface TeleprompterListener {
  // Another scene is on the screen, or the same one with other words.
  shown?(scene: TeleprompterScene): void;
  phaseChanged?(phase: Phase): void;
  // The plan on the page is another one, or was saved, while the dialog is open.
  planChanged?(): void;
  // The countdown is over and the words begin to move.
  started?(scene: TeleprompterScene): void;
  paused?(): void;
  resumed?(): void;
  ended?(scene: TeleprompterScene, end: RunEnd, spokenMs: number): void;
  // `lastSceneId`: the scene that was on the screen.
  closed?(lastSceneId: string): void;
}

// What the teleprompter wants to do after a run. 'next_by_itself': go on without being asked.
export type LeaveWish = 'close' | 'other_scene' | 'next_by_itself';

// Asked before the teleprompter does something that a recorder may have to hold back. Without a
// guard, nothing is.
export interface TeleprompterGuard {
  // Before the countdown. The guard shows the reason itself.
  mayStart(scene: TeleprompterScene): boolean;
  // A moment before the countdown is over; for a recorder that has to run already when the words
  // begin to move. Either `begin` follows, or the phase 'ready' when the countdown was cancelled.
  // When this gives false, the countdown is cancelled.
  prepare(scene: TeleprompterScene): boolean;
  // The countdown is over. When this gives false, the words do not begin to move.
  begin(scene: TeleprompterScene): boolean;
  // Null: the run ends with the last word. A sentence: it is shown, and the run goes on until the
  // person ends it.
  afterLastWord(): string | null;
  // After a run, before another scene is shown or the dialog closes. A later wish takes the place of
  // one that still waits for its answer.
  mayLeave(wish: LeaveWish): boolean | Promise<boolean>;
}

export interface Teleprompter {
  // `opener` gets the focus back in the end.
  open(sceneId: string, opener: HTMLElement): void;
  // To be called when the page shows another plan, also while the dialog is open.
  planChanged(): void;
  slot: HTMLElement;
  // Empty: a place beside the line that is read, for what a recorder sees.
  besideWords: HTMLElement;
  listen(listener: TeleprompterListener): void;
  setGuard(guard: TeleprompterGuard): void;
  // Begins with the countdown.
  start(): void;
  stop(): void;
  hasNext(): boolean;
  goToNext(): void;
  // Puts the focus where every key of the teleprompter works.
  focus(): void;
}
