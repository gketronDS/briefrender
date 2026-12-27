// Decides which of a repository's files are worth reading to explain it: the README, documents
// about its structure and use, and one file for each main part. It sees paths only.
import { posix } from 'node:path';

export interface ListedFile {
  // From the folder that is being explained, with '/' between names.
  path: string;
  blobId: string;
  bytes: number;
}

export interface PartFile {
  // The folder of the part, for example 'apps/web'.
  folder: string;
  // The file that most likely says what the part does; null when there is none.
  file: ListedFile | null;
}

export interface ChosenFiles {
  readme: ListedFile | null;
  guides: ListedFile[];
  manifest: ListedFile | null;
  compose: ListedFile | null;
  parts: PartFile[];
  // Parts beyond the limit, which were not looked at.
  partsLeftOut: string[];
  licences: ListedFile[];
}

export const MOST_PARTS = 16;
const MOST_GUIDES = 6;

const README_NAMES = ['readme.md', 'readme.markdown', 'readme.mdx', 'readme'];
// Files written for coding agents often are the only ones that describe a part.
const AGENT_GUIDE_NAMES = ['agents.md', 'claude.md'];
const MANIFEST_NAMES = ['package.json', 'pyproject.toml', 'cargo.toml'];
const OTHER_PROJECT_FILES = ['go.mod', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'composer.json', 'gemspec', 'dockerfile'];
const COMPOSE_NAMES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];
const ENTRY_FILE = /^(?:src\/)?(?:index|main|mod|lib|app|server|cli|__init__)\.(?:ts|tsx|js|mjs|jsx|py|go|rs)$/;
// Too wide rather than too narrow: a needless hint to read a file costs less than a missed one.
const LICENCE_NAME = /^(?:(?:licen[cs]es?|copying|unlicense)(?:[._-].*)?|[\w.-]+[-_]licen[cs]es?(?:\.\w+)?)$/i;
const PROGRAM_OR_DATA = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|swift|cs?|h|cpp|php|sh|json|ya?ml|toml|xml|css|svg|png|lock|snap|hbs|tmpl)$/i;

const ROOT_GUIDE = /^(?:architecture|overview|contributing|agents|claude)\.mdx?$/i;
const DOCUMENT_GUIDE = /^(?:docs?|documentation)\/(?:[^/]+\/)?[^/]*(?:architecture|overview|introduction|getting[-_ ]?started|quick[-_ ]?start|installation|usage|concepts|how[-_ ]it[-_ ]works|index)[^/]*\.mdx?$/i;

// Folders whose children are the parts, rather than being one part.
const CONTAINER_FOLDERS = new Set(['apps', 'packages', 'services', 'crates', 'libs', 'modules', 'plugins', 'cmd', 'projects']);
const NOT_A_PART = new Set([
  'docs', 'doc', 'documentation', 'test', 'tests', '__tests__', 'e2e', 'fixtures', 'examples', 'example', 'samples', 'demo', 'demos',
  'scripts', 'patches', 'vendor', 'third_party', 'node_modules', 'dist', 'build', 'assets', 'images', 'public', 'specs', 'benchmarks',
]);

export function isLicenceFile(path: string): boolean {
  const name = posix.basename(path);
  return LICENCE_NAME.test(name) && !PROGRAM_OR_DATA.test(name);
}

function nameOf(file: ListedFile): string {
  return posix.basename(file.path).toLowerCase();
}

function folderOf(path: string): string {
  const folder = posix.dirname(path);
  return folder === '.' ? '' : folder;
}

function firstNamed(files: readonly ListedFile[], names: readonly string[]): ListedFile | null {
  for (const name of names) {
    const found = files.find((file) => nameOf(file) === name);
    if (found !== undefined) {
      return found;
    }
  }
  return null;
}

// 'apps/web' for 'apps/web/src/index.ts', 'web' for 'web/README.md', null for a file that is in
// no part.
function partFolderOf(path: string): string | null {
  const names = path.split('/');
  const [first = '', second = ''] = names;
  const isPartName = (name: string) => !name.startsWith('.') && !NOT_A_PART.has(name.toLowerCase());
  if (CONTAINER_FOLDERS.has(first.toLowerCase())) {
    return names.length > 2 && isPartName(second) ? `${first}/${second}` : null;
  }
  return names.length > 1 && isPartName(first) ? first : null;
}

function describePart(folder: string, files: readonly ListedFile[]): PartFile & { isProject: boolean } {
  const directFiles = files.filter((file) => folderOf(file.path) === folder);
  const entryFile = files
    .filter((file) => ENTRY_FILE.test(file.path.slice(folder.length + 1)))
    .sort((one, other) => one.path.length - other.path.length)[0];
  const readme = firstNamed(directFiles, README_NAMES) ?? firstNamed(directFiles, AGENT_GUIDE_NAMES);
  const manifest = firstNamed(directFiles, MANIFEST_NAMES);
  const isInContainer = folder.includes('/');
  const isProject = readme !== null || manifest !== null || firstNamed(directFiles, OTHER_PROJECT_FILES) !== null || isInContainer;
  // The comment at the top of the program says more than a manifest, which often has no
  // description, except for a folder with nothing else.
  return { folder, file: readme ?? entryFile ?? manifest, isProject };
}

function chooseParts(files: readonly ListedFile[]): PartFile[] {
  const filesByFolder = new Map<string, ListedFile[]>();
  for (const file of files) {
    const folder = partFolderOf(file.path);
    if (folder === null) continue;
    const inFolder = filesByFolder.get(folder);
    if (inFolder === undefined) {
      filesByFolder.set(folder, [file]);
    } else {
      inFolder.push(file);
    }
  }
  const parts = [...filesByFolder].map(([folder, inFolder]) => describePart(folder, inFolder));
  // Parts that something describes come first, and those at the top of the repository before
  // those inside a folder of many; then by name, so the choice is always the same.
  const rank = (part: PartFile) => (part.file === null ? 2 : 0) + (part.folder.includes('/') ? 1 : 0);
  return parts
    .filter((part) => part.isProject)
    .sort((one, other) => rank(one) - rank(other) || (one.folder < other.folder ? -1 : 1))
    .map(({ folder, file }) => ({ folder, file }));
}

export function chooseFiles(files: readonly ListedFile[]): ChosenFiles {
  const rootFiles = files.filter((file) => folderOf(file.path) === '');
  const parts = chooseParts(files);
  const rootGuides = rootFiles.filter((file) => ROOT_GUIDE.test(file.path));
  const documentGuides = files.filter((file) => DOCUMENT_GUIDE.test(file.path));
  return {
    readme: firstNamed(rootFiles, README_NAMES),
    guides: [...rootGuides, ...documentGuides].slice(0, MOST_GUIDES),
    manifest: firstNamed(rootFiles, MANIFEST_NAMES),
    compose: firstNamed(rootFiles, COMPOSE_NAMES),
    parts: parts.slice(0, MOST_PARTS),
    partsLeftOut: parts.slice(MOST_PARTS).map((part) => part.folder),
    licences: files.filter((file) => isLicenceFile(file.path)),
  };
}
