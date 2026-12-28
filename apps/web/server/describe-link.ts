// What the page "New video" says about a pasted link before anyone opens it: what it leads to, and
// a name for the video. Only the text of the link is looked at.
import { IntakeError } from '../../orchestrator/sources/intake/intake-error.ts';
import { recogniseLink } from '../../orchestrator/sources/intake/recognise-link.ts';
import type { RecognisedLink } from '../../orchestrator/sources/intake/recognise-link.ts';
import { MAX_TITLE_LENGTH } from './new-video-types.ts';
import type { LinkWords } from './new-video-types.ts';

// `problem` is a sentence for the page.
export function describeLink(text: string): LinkWords | { problem: string } {
  try {
    const link = recogniseLink(text);
    return { sourceName: link.label, title: titleFor(link).slice(0, MAX_TITLE_LENGTH).trim() };
  } catch (error) {
    if (!(error instanceof IntakeError)) throw error;
    return { problem: error.message };
  }
}

function titleFor(link: RecognisedLink): string {
  switch (link.kind) {
    case 'repository':
      return link.name;
    case 'folder':
      return link.path.split('/').at(-1) ?? link.name;
    case 'repository_file':
      return withoutEnding(link.filename);
    case 'page':
      return titleOfPage(link.url);
  }
}

// The last part of an address is often the title of the page: '/blog/how-we-test' is "How we test".
function titleOfPage(url: URL): string {
  const lastPart = url.pathname.split('/').findLast((part) => part !== '') ?? '';
  const words = withoutEnding(readable(lastPart)).replace(/[-_\s]+/g, ' ').trim();
  return /\p{L}{2}/u.test(words) ? words.charAt(0).toUpperCase() + words.slice(1) : url.hostname.replace(/^www\./, '');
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
