// What the teleprompter is given, and what it tells a recorder. Types only.
export interface TeleprompterScene {
  id: string;
  // Such as 'Scene 2'.
  name: string;
  // What stands in the text box.
  text: string;
  isSaved: boolean;
  // Null when the plan has no usable length for the scene.
  plannedSeconds: number | null;
  // The pace of the plan.
  wordsPerSecond: number;
}

// 'last_word': the words are over. 'done': the person pressed Done. 'left': the person closed the
// teleprompter or went to another scene in the middle.
export type RunEnd = 'last_word' | 'done' | 'left';

// Every `started` is followed by exactly one `ended`, and that comes before `closed`.
export interface TeleprompterListener {
  // The countdown is over and the words begin to move.
  started?(scene: TeleprompterScene): void;
  paused?(): void;
  resumed?(): void;
  ended?(scene: TeleprompterScene, end: RunEnd, spokenMs: number): void;
  closed?(): void;
}

export interface Teleprompter {
  // `opener` gets the focus back in the end.
  open(sceneId: string, opener: HTMLElement): void;
  slot: HTMLElement;
  listen(listener: TeleprompterListener): void;
}
