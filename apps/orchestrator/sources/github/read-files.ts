// Reads a repository's list of files at one commit, and the text of single files. Everything is
// asked of GitHub's interface: nothing is cloned, unpacked or run.
import { z } from 'zod';
import { UNSUPPORTED_CHARACTER } from '../../../../packages/contracts/src/brief.ts';
import { CommitIdSchema, CountSchema } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { ListedFile } from './choose-files.ts';
import type { GitHubClient } from './github-client.ts';
import { parseReply } from './parse-reply.ts';

// GitHub itself stops a list at 100,000 entries or 7 MB and then says that it is cut short.
const MAX_LIST_BYTES = 12_000_000;
export const MAX_FILE_BYTES = 300_000;
// Longer than any path a brief's fact can hold.
const MAX_PATH_LENGTH = 500;

const TreeReplySchema = z.object({
  truncated: z.boolean(),
  tree: z.array(z.object({ path: z.string(), mode: z.string(), type: z.string(), sha: z.string(), size: CountSchema.optional() })),
});
const BlobReplySchema = z.object({ encoding: z.literal('base64'), content: z.string() });

const REGULAR_FILE_MODES = new Set(['100644', '100755']);

function isUsablePath(path: string): boolean {
  const names = path.split('/');
  const hasOddCharacter = path.includes('\\') || UNSUPPORTED_CHARACTER.test(path) || /^[A-Za-z]:/.test(path);
  const hasOddName = names.some((name) => name.trim() === '' || name === '..');
  return path.length <= MAX_PATH_LENGTH && !hasOddCharacter && !hasOddName;
}

export interface FileList {
  files: ListedFile[];
  // False when GitHub cut the list short.
  isWhole: boolean;
}

// Links to other places (symbolic links, submodules) are no files of their own and are left out.
export async function listFiles(client: GitHubClient, commit: string): Promise<FileList> {
  const raw = await client.get(`/git/trees/${commit}?recursive=1`, undefined, MAX_LIST_BYTES);
  const reply = parseReply(TreeReplySchema, raw, 'the list of files');
  const files = new Map<string, ListedFile>();
  for (const entry of reply.tree) {
    const isFile = entry.type === 'blob' && REGULAR_FILE_MODES.has(entry.mode);
    // The id goes into a request path, so it has to be one.
    if (isFile && isUsablePath(entry.path) && CommitIdSchema.safeParse(entry.sha).success) {
      files.set(entry.path, { path: entry.path, blobId: entry.sha, bytes: entry.size ?? 0 });
    }
  }
  return { files: [...files.values()], isWhole: !reply.truncated };
}

export type FileReading = { text: string } | { problem: 'too_large' | 'not_text' };

// A file kept with Git LFS holds only a note about where the real file is.
const LFS_NOTE = 'version https://git-lfs.github.com/spec/';

export async function readTextFile(client: GitHubClient, file: ListedFile): Promise<FileReading> {
  if (file.bytes > MAX_FILE_BYTES) {
    return { problem: 'too_large' };
  }
  const reply = parseReply(BlobReplySchema, await client.get(`/git/blobs/${file.blobId}`), 'a file');
  const bytes = Buffer.from(reply.content, 'base64');
  // The list may have given no size, or a wrong one.
  if (bytes.length > MAX_FILE_BYTES) {
    return { problem: 'too_large' };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { problem: 'not_text' };
  }
  const isText = !text.includes('\u0000') && !text.startsWith(LFS_NOTE);
  return isText ? { text } : { problem: 'not_text' };
}
