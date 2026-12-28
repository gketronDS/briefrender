// project.json: the small file that says which saved project a job folder came from. Its version
// is named by id, because after a restored backup another version can have the same number. It
// never holds the address of the database or the place of the stored files.
import { join } from 'node:path';
import { z } from 'zod';
import { readFileSafely } from '../../media-executor/src/brief-deck/safe-file.ts';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { firstProblem } from './input-problem.ts';
import { fileSystemError } from './plan-files.ts';
import { refused } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';

export const PROJECT_FILE = 'project.json';
const FORMAT = 'briefrender-project-link/1';
const MAX_BYTES = 10_000;

// As saveRequest derives it. PostgreSQL refuses some other texts with an error, and then the note
// could never be settled.
const SAVE_REQUEST_ID = /^saveVersion:[0-9a-f]{64}$/;

const ProjectFileSchema = z.strictObject({
  format: z.literal(FORMAT),
  project_id: z.string(),
  version_number: z.number().int().min(1),
  version_id: z.string(),
  pending: z.strictObject({ kind: z.literal('version'), mutation_id: z.string().regex(SAVE_REQUEST_ID) }).nullable(),
});

// A save that was sent and whose answer is not noted yet. `kind` leaves room for other things
// that a folder may save later.
export interface PendingRequest {
  kind: 'version';
  mutationId: string;
}

export interface ProjectLink {
  projectId: string;
  versionNumber: number;
  versionId: string;
  pending: PendingRequest | null;
}

export async function readProjectLink(folder: string): Promise<{ status: 'linked'; link: ProjectLink } | { status: 'none' } | Refused> {
  const reading = await readFileSafely(join(folder, PROJECT_FILE), { maxBytes: MAX_BYTES });
  if (reading.status === 'failed') {
    const { reason } = reading;
    if (typeof reason === 'string') {
      return damaged(reason === 'too_large' ? 'it is too large' : 'it is not a file');
    }
    return reason.errorCode === 'ENOENT' ? { status: 'none' } : damaged(reason.errorCode);
  }
  try {
    const file = ProjectFileSchema.parse(JSON.parse(Buffer.from(reading.bytes).toString('utf8')));
    const pending = file.pending === null ? null : { kind: file.pending.kind, mutationId: file.pending.mutation_id };
    return { status: 'linked', link: { projectId: file.project_id, versionNumber: file.version_number, versionId: file.version_id, pending } };
  } catch (error) {
    return damaged(firstProblem(error));
  }
}

function damaged(reason: string): Refused {
  return refused('link_damaged', `project.json cannot be used (${reason}), so it is not known which project this folder belongs to. Open the project into a new folder instead.`);
}

// Throws a file system error when the folder cannot be written.
export async function writeProjectLink(folder: string, link: ProjectLink): Promise<void> {
  const { projectId, versionNumber, versionId, pending } = link;
  const file: z.input<typeof ProjectFileSchema> = {
    format: FORMAT,
    project_id: projectId,
    version_number: versionNumber,
    version_id: versionId,
    pending: pending === null ? null : { kind: pending.kind, mutation_id: pending.mutationId },
  };
  await writeFileAtomically(join(folder, PROJECT_FILE), JSON.stringify(file, null, 2) + '\n');
}

// For a project that is saved already: failing to note it is a warning and not a failed save.
export async function tryToLink(folder: string, link: ProjectLink): Promise<string | null> {
  try {
    await writeProjectLink(folder, link);
    return null;
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return `${PROJECT_FILE} could not be written (${fileError.code}), so this folder does not say yet what was saved. Run the same command again; it cannot save twice.`;
  }
}
