// Reads a web address that a user pasted or a site redirected to, and refuses at once the ones
// that can be judged by their text. What the name leads to is checked later, by the fetch.
import { isIP } from 'node:net';
import { IntakeError } from './intake-error.ts';
import { isPublicAddress } from './public-address.ts';

const MAX_LENGTH = 2_048;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
// 'github.com/x', typed without https://. A name with a port, 'localhost:3000', is not one, and
// is refused below because its "scheme" is not the web's.
const STARTS_WITH_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]|$)/i;
// Names that only a private network gives out. The lookup would catch them too, but for these
// the sentence can be clearer, and no lookup is sent.
const PRIVATE_NAME = /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|private|home\.arpa)$/;

const NOT_PUBLIC = 'That address is not on the public web, so it cannot be opened. Use a link that anyone can open, or drop the file here.';

export function parsePublicUrl(text: string): URL {
  const typed = text.trim();
  if (typed === '' || typed.length > MAX_LENGTH || /\s/.test(typed)) {
    throw notALink();
  }
  const withScheme = !HAS_SCHEME.test(typed) && STARTS_WITH_HOST.test(typed) ? `https://${typed}` : typed;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw notALink();
  }
  checkPublicUrl(url);
  // The part after '#' is for a browser only.
  url.hash = '';
  return url;
}

// URL has already turned every way to write a host into one: 0x7f.1 is 127.0.0.1 here.
export function checkPublicUrl(url: URL): void {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw notALink();
  }
  if (url.username !== '' || url.password !== '') {
    throw new IntakeError('needs_account', 'That link holds a user name or password. Use a link that opens without signing in.');
  }
  // URL leaves the port empty when it is the scheme's own.
  if (url.port !== '') {
    throw notPublic();
  }
  const host = hostOf(url);
  const isPublic = isIP(host) === 0 ? host.includes('.') && !PRIVATE_NAME.test(host) : isPublicAddress(host);
  if (!isPublic) {
    throw notPublic();
  }
}

// Without the brackets of an IPv6 address and without the dot that may end a name.
export function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

export function notPublic(): IntakeError {
  return new IntakeError('address_not_public', NOT_PUBLIC);
}

function notALink(): IntakeError {
  return new IntakeError('not_a_link', 'That is not a web link. A link starts with https://, such as https://github.com/langfuse/langfuse.');
}
