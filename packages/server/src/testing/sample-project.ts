// Real files, real services and prepared versions, for tests of the operations.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Database } from '../db/database.ts';
import { openFolderObjectStore } from '../objects/folder-object-store.ts';
import type { LocalFile } from '../projects/deck-files.ts';
import type { OriginalFile } from '../projects/original-file.ts';
import { prepareVersion } from '../projects/prepare-version.ts';
import type { PreparedVersion } from '../projects/prepare-version.ts';
import type { ProjectServices } from '../projects/project-services.ts';
import { sampleDeck, samplePlan } from './sample-documents.ts';

type Json = Record<string, unknown>;

export interface SampleProject {
  // Holds the job's own files, the object store and whatever a test writes.
  folder: string;
  services: ProjectServices;
  picture: LocalFile;
  remove(): Promise<void>;
}

export async function createSampleProject(database: Database): Promise<SampleProject> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-project-'));
  const services: ProjectServices = {
    database,
    objects: openFolderObjectStore(join(folder, 'store')),
    clock: { now: () => new Date('2026-01-02T03:04:05Z') },
    ids: { newId: randomUUID },
  };
  const picture = await writeLocalFile(folder, 'assets/a.png', `picture ${folder}`);
  return { folder, services, picture, remove: () => rm(folder, { recursive: true }) };
}

export async function writeLocalFile(folder: string, path: string, content: string | Buffer, mediaType = 'image/png'): Promise<LocalFile> {
  const sourcePath = join(folder, path);
  const bytes = Buffer.from(content);
  await mkdir(dirname(sourcePath), { recursive: true });
  await writeFile(sourcePath, bytes);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { path, sourcePath, sha256, sizeBytes: bytes.length, mediaType };
}

// The sample deck, showing this picture, and the sample plan.
export function sampleVersion(picture: LocalFile, changes: { deck?: Json; plan?: Json | null } = {}): PreparedVersion {
  const background = { sha256: picture.sha256, media_type: picture.mediaType, path: picture.path };
  const units = [{ id: 'u1', index: 1, kind: 'slide', background }];
  const planJson = changes.plan === null ? null : samplePlan(changes.plan);
  const result = prepareVersion({ deckJson: sampleDeck({ units, ...changes.deck }), planJson, files: [picture] });
  assert.ok(result.status === 'ready', JSON.stringify(result));
  return result.prepared;
}

// A made-up PowerPoint file, and the `source` of a deck that was read from it.
export async function writeOriginal(folder: string, fileName: string): Promise<{ original: OriginalFile; source: Json }> {
  const file = await writeLocalFile(folder, fileName, `slides of ${fileName}`, 'application/octet-stream');
  return { original: { ...file, fileName }, source: { format: 'pptx', filename: fileName, sha256: file.sha256 } };
}
