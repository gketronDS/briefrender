// Whether the objects folder really holds what the database says is kept. A file can be missing
// there: somebody deleted it, a disk is not connected, or the setting names another folder.
import type { ObjectStore, Principal } from '../../../packages/server/src/ports.ts';
import { pptxSourceSha256 } from '../../../packages/server/src/projects/deck-files.ts';
import { findOriginal } from '../../../packages/server/src/projects/find-original.ts';
import type { KeptFile } from '../../../packages/server/src/projects/find-original.ts';
import type { OpenedFile } from '../../../packages/server/src/projects/open-project.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import { originalState } from './unstored-files.ts';
import type { OriginalState } from './unstored-files.ts';

// The PowerPoint file that exactly this deck was read from, or null when it is not kept. One
// whose stored file is missing is not kept either: the person has to add it again.
export async function findStoredOriginal(services: ProjectServices, principal: Principal, projectId: string, deckJson: unknown): Promise<KeptFile | null> {
  const { source } = deckJson as { source: Record<string, unknown> };
  const sha256 = pptxSourceSha256(source);
  if (sha256 === null) {
    return null;
  }
  const kept = await findOriginal(services, principal, { projectId, sha256 });
  const isStored = kept !== null && (await services.objects.has(kept.object));
  return isStored ? kept : null;
}

// Those of the files that are not in the store.
export async function findMissingFiles(objects: ObjectStore, files: readonly OpenedFile[]): Promise<OpenedFile[]> {
  const isStored = await Promise.all(files.map(({ object }) => objects.has(object)));
  return files.filter((_, index) => !isStored[index]);
}

export async function readOriginalState(services: ProjectServices, principal: Principal, projectId: string, deckJson: unknown): Promise<OriginalState> {
  const original = await findStoredOriginal(services, principal, projectId, deckJson);
  return originalState(deckJson, original !== null);
}
