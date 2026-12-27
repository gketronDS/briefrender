// Says what a pasted link leads to, from its text alone: nothing is asked of any site. So the
// page can show at once what was understood, or why the link cannot be used.
import { OwnerNameSchema, RepositoryNameSchema } from '../../../../packages/contracts/src/repository-evidence.ts';
import { IntakeError } from './intake-error.ts';
import { hostOf, parsePublicUrl } from './public-url.ts';

interface InRepository {
  owner: string;
  name: string;
}

// `label` says in a few words what the link is, for people.
export type RecognisedLink =
  | ({ kind: 'repository'; label: string; ref?: string } & InRepository)
  // Decoded, without slashes at its ends. `ref` is the first part after /tree/: a branch whose
  // name holds a "/" can be told from a folder only when the link writes it as %2F.
  | ({ kind: 'folder'; label: string; ref: string; path: string } & InRepository)
  // `download` gives the file itself; `page` is the address that a person would open.
  | ({ kind: 'repository_file'; label: string; filename: string; download: URL; page: string } & InRepository)
  | { kind: 'page'; label: string; url: URL };

// These show files of GitHub under the same path that GitHub uses.
const SHOWS_GITHUB_FILES: ReadonlySet<string> = new Set(['nbviewer.org', 'nbviewer.jupyter.org', 'colab.research.google.com']);
// First parts of github.com addresses that are GitHub's own pages and no owner.
const GITHUB_PAGES: ReadonlySet<string> = new Set([
  'about', 'apps', 'collections', 'customer-stories', 'enterprise', 'events', 'explore', 'features', 'join', 'login', 'marketplace', 'new', 'notifications',
  'orgs', 'pricing', 'readme', 'search', 'security', 'settings', 'signup', 'site', 'solutions', 'sponsors', 'team', 'topics', 'trending', 'users',
]);

// A site and everything under it, its name for people and, where the site also has public pages of
// its own, the paths under which people's own files are.
const NEEDS_ACCOUNT: readonly [string, string, RegExp?][] = [
  ['docs.google.com', 'Google Docs'], ['drive.google.com', 'Google Drive'], ['colab.research.google.com', 'Google Colab'],
  ['dropbox.com', 'Dropbox', /^\/(?:home|s|scl|sh|t)(?:\/|$)/], ['1drv.ms', 'OneDrive'], ['onedrive.live.com', 'OneDrive'], ['sharepoint.com', 'SharePoint'],
  // Notion ends the address of every page that people write with 32 of these signs.
  ['notion.so', 'Notion', /[0-9a-f]{32}\/?$/], ['atlassian.net', 'Jira and Confluence'],
  ['linear.app', 'Linear', /^\/[^/]+\/(?:issue|project|initiative|document|team|view)(?:\/|$)/],
  ['figma.com', 'Figma', /^\/(?:file|design|board|proto|slides|deck|make)\//],
  ['accounts.google.com', 'Google'], ['login.microsoftonline.com', 'Microsoft'], ['login.live.com', 'Microsoft'],
];
// Where sites send people who are not signed in.
const SIGN_IN_PAGE = /\/(?:log[-_]?in|sign[-_]?in|sso|authorize)(?:\/|\.[a-z]+)?$/i;
const VIDEO_SITES: readonly string[] = ['youtube.com', 'youtu.be', 'vimeo.com', 'loom.com'];
const OTHER_CODE_SITES: readonly [string, string][] = [['gitlab.com', 'GitLab'], ['bitbucket.org', 'Bitbucket'], ['gist.github.com', 'GitHub Gist']];

const KIND_OF_FILE: readonly [string, string][] = [
  ['.ipynb', 'A notebook'], ['.pdf', 'A PDF'], ['.pptx', 'A PowerPoint deck'], ['.docx', 'A Word document'], ['.md', 'A Markdown document'], ['.txt', 'A text file'],
];

export function recogniseLink(text: string): RecognisedLink {
  return recogniseUrl(parsePublicUrl(text));
}

function recogniseUrl(url: URL): RecognisedLink {
  const host = hostOf(url).replace(/^www\./, '');

  if (host === 'github.com') {
    return recogniseGitHub(url, decodedSegments(url));
  }
  if (host === 'raw.githubusercontent.com') {
    return recogniseRawFile(decodedSegments(url));
  }
  if (SHOWS_GITHUB_FILES.has(host) && url.pathname.startsWith('/github/')) {
    return recogniseGitHub(url, decodedSegments(url).slice(1));
  }
  const account = NEEDS_ACCOUNT.find(([site, , paths]) => isUnder(host, site) && (paths === undefined || paths.test(url.pathname)))?.[1] ?? null;
  if (account !== null) {
    throw new IntakeError('needs_account', `${account} asks people to sign in, so that link cannot be opened. Download the file from there as a PDF, Word or PowerPoint file and drop it here.`);
  }
  if (VIDEO_SITES.some((site) => isUnder(host, site))) {
    throw new IntakeError('link_not_supported', 'That link leads to a video, and only text can be read. Use a page, a document or a repository about it.');
  }
  const codeSite = OTHER_CODE_SITES.find(([site]) => isUnder(host, site))?.[1] ?? null;
  if (codeSite !== null) {
    throw new IntakeError('link_not_supported', `Links to ${codeSite} are not supported yet, only links to repositories on GitHub. You can download a file from there and drop it here.`);
  }
  return { kind: 'page', label: `A web page on ${host}`, url };
}

// For the address where a site's redirects ended: it may be a page to sign in on, or lead to
// something on GitHub that has a better way to be read.
export function recogniseFinalAddress(asked: URL, final: URL): RecognisedLink {
  const wasSentToSignIn = SIGN_IN_PAGE.test(final.pathname) && !SIGN_IN_PAGE.test(asked.pathname);
  if (wasSentToSignIn) {
    throw new IntakeError('needs_account', 'That site asks people to sign in, so the link cannot be opened. Download the file or save the page as a PDF, and drop it here.');
  }
  return recogniseUrl(final);
}

function recogniseGitHub(url: URL, segments: string[]): RecognisedLink {
  const [owner, typedName, view, ref, ...path] = segments;
  if (owner === undefined || GITHUB_PAGES.has(owner.toLowerCase())) {
    return { kind: 'page', label: 'A web page on github.com', url };
  }
  if (typedName === undefined) {
    throw new IntakeError('link_not_supported', 'That link leads to a person or company on GitHub. Open one of the repositories there and use its link.');
  }
  const repository = repositoryOf(owner, typedName.replace(/\.git$/, ''));
  const fullName = `${repository.owner}/${repository.name}`;
  if (view === undefined) {
    return { kind: 'repository', label: `The GitHub repository ${fullName}`, ...repository };
  }
  if (view === 'tree' && ref !== undefined) {
    return path.length === 0
      ? { kind: 'repository', label: `The GitHub repository ${fullName}, at ${ref}`, ...repository, ref }
      : { kind: 'folder', label: `The folder ${path.join('/')} in the GitHub repository ${fullName}`, ...repository, ref, path: path.join('/') };
  }
  if ((view === 'blob' || view === 'raw' || view === 'blame') && ref !== undefined && path.length > 0) {
    return repositoryFile(repository, [ref, ...path]);
  }
  throw new IntakeError('link_not_supported', 'That page of GitHub cannot be read. Use the link of the repository itself, or of a file or folder in it.');
}

// raw.githubusercontent.com/<owner>/<name>/<branch>/<path>; GitHub's own buttons write the branch
// as refs/heads/<branch>.
function recogniseRawFile(segments: string[]): RecognisedLink {
  const [owner, name, ...rest] = segments;
  const refAndPath = rest[0] === 'refs' && rest[1] === 'heads' ? rest.slice(2) : rest;
  if (owner === undefined || name === undefined || refAndPath.length < 2) {
    throw new IntakeError('link_not_supported', 'That link to a file on GitHub is not complete. Open the file on GitHub and copy its address.');
  }
  return repositoryFile(repositoryOf(owner, name), refAndPath);
}

// GitHub finds out itself where the branch ends and the path begins, for the page and the file.
function repositoryFile(repository: InRepository, refAndPath: string[]): RecognisedLink {
  const parts = refAndPath.flatMap((part) => part.split('/'));
  const filename = parts.at(-1) ?? '';
  const encoded = parts.map(encodeURIComponent).join('/');
  const fullName = `${repository.owner}/${repository.name}`;
  const kind = KIND_OF_FILE.find(([ending]) => filename.toLowerCase().endsWith(ending))?.[1] ?? 'A file';
  return {
    kind: 'repository_file',
    label: `${kind} in the GitHub repository ${fullName}`,
    ...repository,
    filename,
    download: new URL(`https://raw.githubusercontent.com/${fullName}/${encoded}`),
    page: `https://github.com/${fullName}/blob/${encoded}`,
  };
}

function repositoryOf(owner: string, name: string): InRepository {
  if (!OwnerNameSchema.safeParse(owner).success || !RepositoryNameSchema.safeParse(name).success) {
    throw new IntakeError('link_not_supported', 'That is not the name of a GitHub repository. Its link looks like https://github.com/langfuse/langfuse.');
  }
  return { owner, name };
}

// The parts of a GitHub path as people read them; one that was written with %2F holds a "/". The
// rest of the code puts them into new addresses, so what would mean something else there is refused.
function decodedSegments(url: URL): string[] {
  try {
    const segments = url.pathname.split('/').filter((segment) => segment !== '').map(decodeURIComponent);
    const names = segments.flatMap((segment) => segment.split('/'));
    if (names.every((name) => !['', '.', '..'].includes(name) && !/[\\\p{Cc}]/u.test(name))) {
      return segments;
    }
  } catch {
    // A "%" that stands for nothing.
  }
  throw new IntakeError('not_a_link', 'That link holds signs that cannot be read. Copy it again from the address bar.');
}

function isUnder(host: string, site: string): boolean {
  return host === site || host.endsWith(`.${site}`);
}
