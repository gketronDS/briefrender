// Answers as GitHub does about the files of a made-up repository.
import { createFakeGitHub } from './fake-github.ts';
import type { FakeReply } from './fake-github.ts';

export const COMMIT = 'c'.repeat(40);

export interface FakeRepository {
  files: Record<string, string | Uint8Array>;
  about?: Record<string, unknown>;
  // Further entries for the list of files, such as a symbolic link.
  entries?: Record<string, unknown>[];
  truncated?: boolean;
  // Answers instead of the usual reply when it returns one.
  override?: (path: string) => FakeReply | undefined;
}

export function createFakeRepository({ files, about = {}, entries = [], truncated = false, override }: FakeRepository) {
  const blobId = (index: number) => index.toString(16).padStart(40, '0');
  const contents = Object.entries(files).map(([path, content]) => ({ path, bytes: Buffer.from(content as Uint8Array) }));
  return createFakeGitHub((path) => {
    const other = override?.(path);
    if (other !== undefined) return other;
    if (path === '') {
      return { json: { full_name: 'example-org/example-repo', default_branch: 'main', description: null, license: null, ...about } };
    }
    if (path === '/commits/main?per_page=1') return { json: { sha: COMMIT } };
    if (path === `/git/trees/${COMMIT}?recursive=1`) {
      const listed = contents.map(({ path: filePath, bytes }, index) => ({ path: filePath, mode: '100644', type: 'blob', sha: blobId(index), size: bytes.length }));
      return { json: { truncated, tree: [...listed, ...entries] } };
    }
    const content = contents.find((_, index) => path === `/git/blobs/${blobId(index)}`);
    return content === undefined ? { status: 404 } : { json: { encoding: 'base64', content: content.bytes.toString('base64') } };
  });
}
