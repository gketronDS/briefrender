// The typed error every planning stage throws. `code` is for callers to branch on;
// the message is a plain sentence that can be shown to a person.

export type PlanErrorCode = 'invalid_deck' | 'unsupported_element' | 'too_large' | 'model_call_failed';

export class PlanError extends Error {
  readonly code: PlanErrorCode;

  constructor(code: PlanErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PlanError';
    this.code = code;
  }
}
