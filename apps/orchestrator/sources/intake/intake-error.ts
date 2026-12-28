// Why a link or a file was not taken in: one code for programs, and one plain sentence for the
// person who gave it. The sentence is complete, says what to do where something can be done, and
// never repeats what a server sent.
export type IntakeErrorCode =
  | 'not_a_link'
  | 'address_not_public'
  | 'needs_account'
  | 'link_not_supported'
  | 'file_not_supported'
  | 'host_not_found'
  | 'not_found'
  | 'refused_by_site'
  | 'site_unavailable'
  | 'too_many_redirects'
  | 'too_large'
  | 'took_too_long'
  | 'network_error'
  | 'unreadable_reply'
  | 'nothing_to_read'
  | 'unreadable_file'
  // Files are opened in a container only, and that did not work.
  | 'container_unusable'
  | 'stopped';

export class IntakeError extends Error {
  readonly code: IntakeErrorCode;

  constructor(code: IntakeErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'IntakeError';
    this.code = code;
  }
}
