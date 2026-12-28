// The typed error of the story step. `code` is for callers to branch on; the message is a plain
// sentence that can be shown to a person.
export type StoryErrorCode = 'nothing_supported' | 'cannot_change' | 'cannot_be_a_brief';

export class StoryError extends Error {
  readonly code: StoryErrorCode;

  constructor(code: StoryErrorCode, message: string) {
    super(message);
    this.name = 'StoryError';
    this.code = code;
  }
}
