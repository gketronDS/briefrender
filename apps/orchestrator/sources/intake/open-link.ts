// Goes and gets what a recognised link leads to: one file, or a choice between the notebooks of a
// folder. A repository is not opened here, because it has a reader of its own.
import { z } from 'zod';
import { createGitHubClient } from '../github/github-client.ts';
import { GitHubError } from '../github/github-errors.ts';
import { IntakeError } from './intake-error.ts';
import { hostOf } from './public-url.ts';
import { recogniseFinalAddress } from './recognise-link.ts';
import type { RecognisedLink } from './recognise-link.ts';
import type { SafeFetch } from './safe-fetch.ts';

export interface FileToRead {
  kind: 'file';
  filename: string;
  bytes: Uint8Array;
  contentType: string;
  // The address for people.
  url: string;
}

export interface RepositoryToRead {
  kind: 'repository';
  owner: string;
  name: string;
  ref?: string;
  path?: string;
}

export interface NotebookChoice {
  kind: 'choose';
  // Each link can be opened like one that the user pasted.
  notebooks: { name: string; link: string }[];
  // True when GitHub lists no more of the folder than this.
  mayBeMore: boolean;
}

export interface OpenLinkOptions {
  safeFetch: SafeFetch;
  // For GitHub's own interface, whose address is fixed.
  fetch: typeof fetch;
  signal?: AbortSignal;
  // Reads a folder as a part of its repository, also when it holds notebooks to choose from.
  wholeFolder?: boolean;
}

const FolderSchema = z.array(z.looseObject({ name: z.string().transform(wholeCharacters), type: z.string() }));
// GitHub gives at most this many entries of a folder.
const FOLDER_LIMIT = 1_000;

export async function openLink(link: RecognisedLink, options: OpenLinkOptions): Promise<FileToRead | RepositoryToRead | NotebookChoice> {
  switch (link.kind) {
    case 'repository':
      return { kind: 'repository', owner: link.owner, name: link.name, ...(link.ref === undefined ? {} : { ref: link.ref }) };
    case 'folder':
      return openFolder(link, options);
    case 'repository_file': {
      const file = await options.safeFetch(link.download, { signal: options.signal });
      return { kind: 'file', filename: link.filename, bytes: file.bytes, contentType: file.contentType, url: link.page };
    }
    case 'page': {
      const file = await options.safeFetch(link.url, { signal: options.signal });
      const reached = recogniseFinalAddress(link.url, new URL(file.url));
      if (reached.kind !== 'page') {
        // A short link to something on GitHub.
        return openLink(reached, options);
      }
      return { kind: 'file', filename: filenameOf(new URL(file.url)), bytes: file.bytes, contentType: file.contentType, url: file.url };
    }
  }
}

async function openFolder(folder: Extract<RecognisedLink, { kind: 'folder' }>, options: OpenLinkOptions): Promise<RepositoryToRead | NotebookChoice> {
  const { owner, name, ref, path } = folder;
  if (options.wholeFolder === true) {
    return { kind: 'repository', owner, name, ref, path };
  }
  // Always without a token: with one, a link could reach what only the token's owner may see.
  const client = createGitHubClient({ repository: { owner, name }, fetch: options.fetch, token: null });
  const notFound = new GitHubError('repository_not_found', 'GitHub has no such public folder. Check that the link opens in a browser window where you are not signed in.');
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  const stop = (): void => client.stop();
  options.signal?.addEventListener('abort', stop, { once: true });
  let reply: unknown;
  try {
    options.signal?.throwIfAborted();
    reply = await client.get(`/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`, notFound);
  } catch (error) {
    if (options.signal?.aborted) {
      throw new IntakeError('stopped', 'Opening the link was stopped.');
    }
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', stop);
  }
  const entries = FolderSchema.safeParse(reply);
  if (!entries.success) {
    throw new IntakeError('unreadable_reply', 'GitHub did not answer with a list of files. Check that the link leads to a folder.');
  }
  const notebooks = entries.data.filter((entry) => entry.type === 'file' && entry.name.toLowerCase().endsWith('.ipynb'));
  if (notebooks.length === 0) {
    return { kind: 'repository', owner, name, ref, path };
  }
  const address = `https://github.com/${owner}/${name}/blob/${encodeURIComponent(ref)}/${encodedPath}`;
  return {
    kind: 'choose',
    notebooks: notebooks.map(({ name: filename }) => ({ name: filename, link: `${address}/${encodeURIComponent(filename)}` })),
    mayBeMore: entries.data.length >= FOLDER_LIMIT,
  };
}

// Half of a character pair, which a hostile name can hold, cannot be written into an address.
function wholeCharacters(text: string): string {
  return Buffer.from(text, 'utf8').toString('utf8');
}

// The last part of the address, or the site's name for its front page.
function filenameOf(url: URL): string {
  const last = url.pathname.split('/').filter((segment) => segment !== '').at(-1);
  if (last === undefined) {
    return hostOf(url);
  }
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}
