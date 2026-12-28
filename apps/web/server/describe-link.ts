// What the page "New video" says about a pasted link before anyone opens it: what it leads to, and
// a name for the video. Only the text of the link is looked at.
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { IntakeError } from '../../orchestrator/sources/intake/intake-error.ts';
import { recogniseLink } from '../../orchestrator/sources/intake/recognise-link.ts';
import type { RecognisedLink } from '../../orchestrator/sources/intake/recognise-link.ts';
import { MAX_TITLE_LENGTH } from './new-video-types.ts';
import type { LinkWords } from './new-video-types.ts';

// The link travels in a header, which has room for about twice this.
const MAX_ENCODED_LENGTH = 8_000;
// '%D1' is one byte.
const ENCODED_BYTE_LENGTH = 3;
// For people. The rest of a long address tells them little.
const MAX_ADDRESS_SHOWN = 80;

// `problem` is a sentence for the page.
export function describeLink(text: string): LinkWords | { problem: string } {
  if (Buffer.byteLength(text) * ENCODED_BYTE_LENGTH > MAX_ENCODED_LENGTH) {
    return { problem: 'That link is too long to be opened. Save the page or the file, and use that.' };
  }
  try {
    const link = recogniseLink(text);
    return { sourceName: link.kind === 'page' ? `The web page ${addressOf(link.url)}` : link.label, title: titleFor(link).slice(0, MAX_TITLE_LENGTH).trim() };
  } catch (error) {
    if (!(error instanceof IntakeError)) throw error;
    return { problem: error.message };
  }
}

function addressOf(url: URL): string {
  const address = `${url.hostname.replace(/^www\./, '')}${readable(url.pathname).replace(/\/$/, '')}`;
  return printableSentence(address.length > MAX_ADDRESS_SHOWN ? `${address.slice(0, MAX_ADDRESS_SHOWN)}…` : address);
}

function titleFor(link: RecognisedLink): string {
  switch (link.kind) {
    case 'repository':
      return link.name;
    case 'folder':
      return `${link.name}: ${link.path.split('/').at(-1) ?? ''}`;
    case 'repository_file': {
      // Every repository has a README, so its name alone says nothing.
      const name = withoutEnding(link.filename);
      return /^(readme|index)$/i.test(name) ? link.name : name;
    }
    case 'page':
      return titleOfPage(link.url);
  }
}

// The last part of an address is often the title of the page: '/blog/how-we-test' is "How we test".
function titleOfPage(url: URL): string {
  const lastPart = url.pathname.split('/').findLast((part) => part !== '') ?? '';
  const words = withoutEnding(readable(lastPart)).replace(/[-_\s]+/g, ' ').trim();
  const site = url.hostname.replace(/^www\./, '');
  if (!/\p{L}{2}/u.test(words)) {
    return site;
  }
  const title = words.charAt(0).toUpperCase() + words.slice(1);
  // One word, such as "Docs", could be of any site.
  return words.includes(' ') ? title : `${title} (${site})`;
}

function readable(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function withoutEnding(fileName: string): string {
  return fileName.replace(/(.)\.[a-z0-9]{1,8}$/i, '$1');
}
