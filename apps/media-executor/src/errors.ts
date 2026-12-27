// The one error type for a deck that cannot be read. A deck file is untrusted
// input, so every way it can be refused has a code that callers can branch on
// and a plain message that can be shown to the person who uploaded it.

export type DeckReadErrorCode =
  | 'unknown_format'
  | 'not_a_zip'
  | 'corrupt_zip'
  | 'too_large'
  | 'unsafe_path'
  | 'forbidden_xml'
  | 'invalid_xml'
  | 'missing_part'
  | 'unsupported_chart'
  | 'unsupported_content'
  | 'unembedded_picture'
  | 'invalid_notebook'
  | 'notebook_not_run'
  | 'nothing_to_show'
  | 'invalid_pdf'
  | 'locked_pdf'
  | 'program_missing'
  | 'program_failed';

export class DeckReadError extends Error {
  readonly code: DeckReadErrorCode;

  // `options.cause` carries a library's technical reason (yauzl, zlib,
  // xmldom), so `message` can stay plain enough to show to a person.
  constructor(code: DeckReadErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DeckReadError';
    this.code = code;
  }
}

// The output folder holds a link that leads somewhere else, so writing through it would put
// files outside the folder the user named. The message is a full reason, ready to print.
export class OutputLinkError extends Error {
  constructor(path: string) {
    super(`${path} is a link that leads out of the output folder`);
    this.name = 'OutputLinkError';
  }
}
