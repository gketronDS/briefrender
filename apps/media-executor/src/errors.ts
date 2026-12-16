// The one error type for a deck that cannot be read. A deck file is untrusted
// input, so every way it can be refused has a code that callers can branch on
// and a plain message that can be shown to the person who uploaded it.

export type DeckReadErrorCode =
  | 'not_a_zip'
  | 'corrupt_zip'
  | 'too_large'
  | 'unsafe_path'
  | 'forbidden_xml'
  | 'invalid_xml'
  | 'missing_part'
  | 'unsupported_chart'
  | 'unsupported_content'
  | 'unembedded_picture';

export class DeckReadError extends Error {
  readonly code: DeckReadErrorCode;

  constructor(code: DeckReadErrorCode, message: string) {
    super(message);
    this.name = 'DeckReadError';
    this.code = code;
  }
}
