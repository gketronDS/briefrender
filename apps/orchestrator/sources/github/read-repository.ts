// Gathers what explains a repository: what it does, for whom, how its main parts fit together
// and how it is used. The result is source material (packages/contracts/src/source-material.ts):
// the repository's own words, each with its file, commit and lines. No model is asked, and
// nothing in the repository is run or followed: its text is material, never instructions.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { BranchNameSchema } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { RepositoryName } from '../../../../packages/contracts/src/repository-evidence.ts';
import { SOURCE_MATERIAL_VERSION, cleanSourceText, parseSourceMaterial } from '../../../../packages/contracts/src/source-material.ts';
import type { MaterialGap, Passage, SourceMaterial } from '../../../../packages/contracts/src/source-material.ts';
import { chooseFiles, isLicenceFile } from './choose-files.ts';
import type { ChosenFiles, ListedFile } from './choose-files.ts';
import { cutText } from './cut-text.ts';
import { createGitHubClient } from './github-client.ts';
import type { GitHubClient } from './github-client.ts';
import { GitHubError, folderNotFound, isAboutOneQuestion, materialUnusable, nothingExplains, readingStopped, refNotFound } from './github-errors.ts';
import { mapWithLimit } from './map-with-limit.ts';
import { parseReply } from './parse-reply.ts';
import { listFiles, readTextFile } from './read-files.ts';
import { choosePassages, gapPlace, passageId, undescribedPart } from './repository-passages.ts';
import type { Candidate, FilesRead, ReadFile } from './repository-passages.ts';

const FILES_AT_ONCE = 4;
const MAX_DESCRIPTION_LENGTH = 1_000;
const MAX_TITLE_LENGTH = 200;
const MAX_ADDRESS_LENGTH = 2_000;
// The material can hold 500 gaps, and nobody reads a longer list of licences.
const MOST_LICENCE_GAPS = 50;

export interface RepositoryToRead extends RepositoryName {
  // A branch, a tag or a commit; the default branch when absent.
  ref?: string;
  // A folder to explain by itself; the whole repository when absent.
  path?: string;
}

export interface RepositoryReadingOptions {
  fetch: typeof fetch;
  token: string | null;
  now: () => Date;
}

const RepositoryReplySchema = z.object({
  full_name: z.string().regex(/^[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+$/).max(200),
  default_branch: z.string(),
  description: z.string().nullish(),
  license: z.object({ spdx_id: z.string().nullish() }).nullish(),
});
const CommitReplySchema = z.object({ sha: z.string().regex(/^[0-9a-fA-F]{40}$/) });

type RepositoryReply = z.output<typeof RepositoryReplySchema>;

async function findCommit(client: GitHubClient, ref: string): Promise<string> {
  // The name goes into a request path, so only names that cannot change the path are sent.
  if (!BranchNameSchema.safeParse(ref).success) {
    throw refNotFound(client.repository);
  }
  try {
    // One changed file at most, because only the commit's id is wanted.
    const raw = await client.get(`/commits/${ref}?per_page=1`, refNotFound(client.repository));
    return parseReply(CommitReplySchema, raw, 'the commit').sha.toLowerCase();
  } catch (error) {
    // GitHub answers 422 for a name that is no commit.
    if (error instanceof GitHubError && error.code === 'not_processed') {
      throw refNotFound(client.repository);
    }
    throw error;
  }
}

// '' for the whole repository, else 'docs/guide/'.
function folderPrefix(path: string | undefined): string {
  const names = (path ?? '').split('/').filter((name) => name !== '' && name !== '.');
  return names.length === 0 ? '' : `${names.join('/')}/`;
}

function filesInFolder(files: ListedFile[], prefix: string): ListedFile[] {
  return files.filter((file) => file.path.startsWith(prefix)).map((file) => ({ ...file, path: file.path.slice(prefix.length) }));
}

const PROBLEM_IN_WORDS = {
  too_large: 'This file is too large to be read',
  not_text: 'This file does not hold readable text',
  not_answered: 'GitHub did not give this file',
} as const;

// Reads every chosen file once. A file that cannot be read becomes a gap; a problem that would
// stop the next file too ends the reading.
async function readChosenFiles(client: GitHubClient, chosen: ChosenFiles): Promise<{ files: FilesRead; gaps: MaterialGap[] }> {
  const partFiles = chosen.parts.flatMap((part) => (part.file === null ? [] : [part.file]));
  const single = [chosen.readme, chosen.manifest, chosen.compose].filter((file) => file !== null);
  const wanted = [...new Set([...single, ...chosen.guides, ...partFiles])];
  client.requireAllowance(wanted.length);

  const gaps: MaterialGap[] = [];
  const texts = new Map<ListedFile, string>();
  const readOne = async (file: ListedFile) => {
    try {
      return await readTextFile(client, file);
    } catch (error) {
      if (!isAboutOneQuestion(error)) throw error;
      return { problem: 'not_answered' as const };
    }
  };
  const readings = await mapWithLimit(wanted, FILES_AT_ONCE, readOne);
  for (const [index, file] of wanted.entries()) {
    const reading = readings[index];
    if (reading !== undefined && 'text' in reading) {
      texts.set(file, reading.text);
    } else if (reading !== undefined) {
      gaps.push({ place: gapPlace(file.path), code: `file_${reading.problem}`, reason: PROBLEM_IN_WORDS[reading.problem] });
    }
  }

  const readFile = (file: ListedFile | null): ReadFile | null => {
    const text = file === null ? undefined : texts.get(file);
    return file === null || text === undefined ? null : { file, text };
  };
  const parts = chosen.parts.flatMap(({ folder, file }) => {
    const read = readFile(file);
    return read === null ? [] : [{ folder, read }];
  });
  const guides = chosen.guides.flatMap((file) => readFile(file) ?? []);
  const files = { readme: readFile(chosen.readme), manifest: readFile(chosen.manifest), compose: readFile(chosen.compose), guides, parts };
  return { files, gaps };
}

const OWN_TERMS = 'its own terms, see the licence file';

// 'NOASSERTION' is GitHub's word for a licence file it does not recognise as one licence.
function licenceName(reply: RepositoryReply, files: ListedFile[], prefix: string): string | null {
  const licenceFolders = files.filter((file) => isLicenceFile(file.path)).map((file) => file.path.slice(0, file.path.lastIndexOf('/') + 1));
  // GitHub names the licence of the whole repository. The folder that is being explained, or one
  // above it, can have another.
  if (licenceFolders.some((folder) => folder !== '' && prefix.startsWith(folder))) {
    return OWN_TERMS;
  }
  const id = reply.license?.spdx_id ?? null;
  if (id !== null && id !== 'NOASSERTION' && /^[A-Za-z0-9.+-]{1,60}$/.test(id)) {
    return id;
  }
  return id === 'NOASSERTION' || licenceFolders.includes('') ? OWN_TERMS : null;
}

// A folder with a licence of its own may not be shown under the licence of the rest.
function licenceGaps(licences: ListedFile[]): MaterialGap[] {
  const deeper = licences.filter((file) => file.path.includes('/'));
  const folders = new Set(deeper.map((file) => file.path.slice(0, file.path.lastIndexOf('/'))));
  const reason = 'This folder has a licence file of its own, so read it before showing anything from the folder';
  const gaps = [...folders].slice(0, MOST_LICENCE_GAPS).map((folder) => ({ place: gapPlace(folder), code: 'licence_of_its_own', reason }));
  const unnamedCount = folders.size - gaps.length;
  if (unnamedCount > 0) {
    gaps.push({ place: 'the list of files', code: 'licences_left_out', reason: `${unnamedCount} more folders have a licence file of their own and are not named here` });
  }
  return gaps;
}

function choiceGaps(chosen: ChosenFiles, isWholeList: boolean): MaterialGap[] {
  const gaps: MaterialGap[] = [];
  if (!isWholeList) {
    gaps.push({ place: 'the list of files', code: 'file_list_cut_short', reason: 'GitHub gave only a part of the list of files, so some parts may be missing' });
  }
  if (chosen.readme === null) {
    gaps.push({ place: 'README', code: 'no_readme', reason: 'There is no README in this folder' });
  }
  gaps.push(...chosen.parts.filter((part) => part.file === null).map((part) => undescribedPart(part.folder)));
  if (chosen.partsLeftOut.length > 0) {
    const reason = `${chosen.partsLeftOut.length} more folders look like parts and were not read, to keep the material short`;
    gaps.push({ place: 'the list of files', code: 'parts_left_out', reason });
  }
  return gaps;
}

const PLACE_IS_A_PATH = /^(?:file_too_large|file_not_text|file_not_answered|part_not_described|comment_not_closed|licence_of_its_own)$/;

// Paths were counted from the explained folder; people need them from the top of the repository.
function fromTheTop(gap: MaterialGap, prefix: string): MaterialGap {
  return PLACE_IS_A_PATH.test(gap.code) ? { ...gap, place: gapPlace(`${prefix}${gap.place}`) } : gap;
}

interface Place {
  repositoryUrl: string;
  commit: string;
  prefix: string;
}

function toPassage(candidate: Candidate, { repositoryUrl, commit, prefix }: Place): Passage {
  const path = `${prefix}${candidate.path}`;
  const { firstLine, lastLine } = candidate;
  const address = path.split('/').map(encodeURIComponent).join('/');
  // Without ?plain=1 GitHub shows a formatted page, which has no line numbers to go to.
  const url = `${repositoryUrl}/blob/${commit}/${address}?plain=1#L${firstLine}-L${lastLine}`;
  return {
    id: passageId({ path, firstLine, lastLine }),
    kind: candidate.kind,
    section: candidate.section.slice(0, 6),
    text: candidate.text,
    ...(candidate.rows === undefined ? {} : { rows: candidate.rows }),
    source: { kind: 'file', path, commit, lines: [firstLine, lastLine] },
    ...(url.length > MAX_ADDRESS_LENGTH ? {} : { url }),
    ...(candidate.helpsWith === null ? {} : { helps_with: candidate.helpsWith }),
  };
}

// The one line that the owners wrote on the repository's page. It is in no file.
function descriptionPassage(description: string, repositoryUrl: string, fullName: string): Passage | null {
  const text = cutText(cleanSourceText(description), MAX_DESCRIPTION_LENGTH).trim();
  if (text === '') {
    return null;
  }
  const source = { kind: 'document' as const, name: `GitHub page of ${fullName}`, locator: 'description' };
  return { id: 'p_description', kind: 'text', section: [], text, source, url: repositoryUrl, helps_with: 'what_it_does' };
}

async function gather(client: GitHubClient, target: RepositoryToRead, now: () => Date): Promise<SourceMaterial> {
  const about = parseReply(RepositoryReplySchema, await client.get(''), 'the repository');
  const commit = await findCommit(client, target.ref ?? about.default_branch);
  const list = await listFiles(client, commit);
  const prefix = folderPrefix(target.path);
  const files = filesInFolder(list.files, prefix);
  if (files.length === 0 && prefix !== '') {
    throw folderNotFound(client.repository);
  }

  const chosen = chooseFiles(files);
  const read = await readChosenFiles(client, chosen);
  const repositoryUrl = `https://github.com/${about.full_name}`;
  const description = prefix === '' ? descriptionPassage(about.description ?? '', repositoryUrl, about.full_name) : null;
  const { candidates, gaps: passageGaps } = choosePassages(read.files, description);
  const passages = candidates.map((candidate) => toPassage(candidate, { repositoryUrl, commit, prefix }));
  if (description !== null) {
    passages.unshift(description);
  }
  if (passages.length === 0) {
    throw nothingExplains(client.repository);
  }
  const folderName = prefix.slice(0, -1);
  const title = folderName === '' ? about.full_name : `${about.full_name}/${folderName}`;
  const gaps = [...choiceGaps(chosen, list.isWhole), ...read.gaps, ...passageGaps, ...licenceGaps(chosen.licences)];
  const reading = parseSourceMaterial({
    schema_version: SOURCE_MATERIAL_VERSION,
    id: `src_${createHash('sha256').update(`${repositoryUrl}@${commit}:${prefix}`.toLowerCase()).digest('hex').slice(0, 16)}`,
    kind: 'repository',
    title: cutText(title, MAX_TITLE_LENGTH).trim(),
    origin: { url: repositoryUrl, commit, read_at: now().toISOString() },
    licence: licenceName(about, list.files, prefix),
    passages,
    gaps: gaps.map((gap) => fromTheTop(gap, prefix)),
  });
  // Every text was made to fit above. Should a repository still hold something that does not,
  // the user gets a sentence and not a crash.
  if (reading.status === 'refused') {
    throw materialUnusable(client.repository);
  }
  return reading.material;
}

export async function readRepository(target: RepositoryToRead, options: RepositoryReadingOptions): Promise<SourceMaterial> {
  const client = createGitHubClient({ repository: { owner: target.owner, name: target.name }, fetch: options.fetch, token: options.token });
  try {
    return await gather(client, target, options.now);
  } catch (error) {
    client.stop();
    // The client's own advice is about collecting pull requests.
    throw error instanceof GitHubError ? readingStopped(error, options.token !== null) : error;
  }
}
