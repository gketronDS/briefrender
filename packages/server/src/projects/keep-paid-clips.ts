// Keeps the paid clips of a job folder with its project, whether or not a voice.json names them.
// Opened elsewhere, the project then finds them again instead of paying a second time.
import { z } from 'zod';
import type { SqlRunner } from '../db/database.ts';
import { readBeforeSaving } from '../db/read-before-saving.ts';
import type { ReadResult } from '../db/read-before-saving.ts';
import { isUuid, mutationIdFor, requestSha256, runMutation } from '../db/run-mutation.ts';
import type { MutationOutcome, RequestIdentity } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import { refuseListedTwice } from './deck-files.ts';
import type { LocalFile } from './deck-files.ts';
import { choosePaidClips } from './paid-clip-files.ts';
import { clipsToAdd, insertPaidClips, pathsToReplace, readNewestPaidClips } from './paid-clip-rows.ts';
import type { PaidClipRow } from './paid-clip-rows.ts';
import { storeMissingFiles, uploadFiles, withStoredAgain } from './project-services.ts';
import type { ProjectServices, WithStoredAgain } from './project-services.ts';
import { projectNotFound } from './refusals.ts';
import { normalizedId } from './version-ref.ts';

const OPERATION = 'keepPaidClips';
const KeptPaidClipsSchema = z.object({
  projectId: z.string(),
  // How many files were not kept before.
  added: z.number().int(),
  // Paths whose newest file was another one until now. That one stays in the database, but
  // openProject gives only the newest. The caller names these: a folder that was opened before a
  // clip was edited puts the earlier file back in this way.
  replaced: z.array(z.string()),
  // See choosePaidClips: the caller names these to the person.
  leftOut: z.array(z.string()),
});

export type KeptPaidClips = z.output<typeof KeptPaidClipsSchema>;

export interface ClipsToKeep {
  projectId: string;
  // What the job folder holds; the paid clips are picked out. Hand them in also when there is no
  // voice.json, or one that cannot be saved.
  files: LocalFile[];
  mutationId?: string;
}

// Makes no new version and no voice track, and can be repeated freely: a clip that is the newest
// of its path already is not kept again, but it is stored again when its stored file is missing.
// Throws an ObjectStoreError when a file cannot be stored; this attempt saved nothing then.
export async function keepPaidClips(services: ProjectServices, principal: Principal, input: ClipsToKeep): Promise<MutationOutcome<WithStoredAgain<KeptPaidClips>>> {
  const listedTwice = refuseListedTwice(input.files);
  if (listedTwice !== null) {
    return { status: 'refused', refusal: listedTwice };
  }
  const projectId = normalizedId(input.projectId);
  const { clips, leftOut } = choosePaidClips(input.files);
  const contents = JSON.stringify(clips.map((clip) => [clip.path, clip.sha256]));
  const request: RequestIdentity<KeptPaidClips> = {
    principal,
    // Not made from the content, as other operations do. A clip can be edited and then put back:
    // the third request has the content of the first, but must be carried out.
    mutationId: input.mutationId ?? mutationIdFor(OPERATION, services.ids.newId()),
    operation: OPERATION,
    requestSha256: requestSha256(OPERATION, [projectId, contents, JSON.stringify(leftOut)]),
    parseValue: (raw) => KeptPaidClipsSchema.parse(raw),
  };
  const before = await readBeforeSaving(services.database, request, (sql) => findPaidClips(sql, principal, projectId));
  if (before.status === 'settled') {
    const storedAgain = before.outcome.status === 'committed' ? await storeMissingFiles(services, principal, clips) : [];
    return withStoredAgain(before.outcome, storedAgain);
  }
  const newClips = clipsToAdd(clips, before.found);
  // All files come before the transaction, so that nothing is called kept that is not there.
  const keptBefore = clips.filter((clip) => !newClips.includes(clip));
  const storedAgain = await storeMissingFiles(services, principal, keptBefore);
  // An id that the caller chose must leave a receipt, so that it cannot be used for something else.
  if (newClips.length === 0 && input.mutationId === undefined) {
    return { status: 'committed', value: { projectId, added: 0, replaced: [], leftOut, storedAgain }, replayed: true };
  }
  const createdAt = services.clock.now();
  await uploadFiles(services, principal, newClips);
  const outcome = await runMutation(services.database, services.clock, {
    ...request,
    lockProjectId: projectId,
    work: async (sql) => {
      // Read again under the lock. A clip that is added only now was kept before, so it is stored.
      const newest = await readNewestPaidClips(sql, principal, projectId);
      const added = clipsToAdd(clips, newest);
      await insertPaidClips(sql, principal, { projectId, clips: added, newest, createdAt });
      const replaced = pathsToReplace(added, newest);
      return { status: 'done', projectId, value: { projectId, added: added.length, replaced, leftOut } };
    },
  });
  return withStoredAgain(outcome, storedAgain);
}

async function findPaidClips(sql: SqlRunner, principal: Principal, projectId: string): Promise<ReadResult<PaidClipRow[]>> {
  const projects = isUuid(projectId)
    ? await sql.query('SELECT id FROM projects WHERE workspace_id = $1 AND id = $2', [principal.workspaceId, projectId])
    : [];
  if (projects.length === 0) {
    return { status: 'refused', refusal: projectNotFound() };
  }
  return { status: 'found', found: await readNewestPaidClips(sql, principal, projectId) };
}
