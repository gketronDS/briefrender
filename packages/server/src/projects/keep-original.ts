// Stores the uploaded PowerPoint file of a project that was created without it.
import { z } from 'zod';
import { readBeforeSaving } from '../db/read-before-saving.ts';
import { mutationIdFor, requestSha256, runMutation } from '../db/run-mutation.ts';
import type { MutationOutcome, RequestIdentity } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import { checkOriginal } from './original-file.ts';
import type { OriginalFile } from './original-file.ts';
import { insertOriginal } from './original-rows.ts';
import { uploadFiles } from './project-services.ts';
import type { ProjectServices } from './project-services.ts';
import { readSavedVersion } from './saved-version.ts';
import { normalizedId } from './version-ref.ts';

const OPERATION = 'keepOriginal';
const KeptOriginalSchema = z.object({ projectId: z.string(), sha256: z.string() });

export type KeptOriginal = z.output<typeof KeptOriginalSchema>;

// Makes no new version: the deck and plan stay as they are, so nobody's open edit becomes stale.
// Keeping the same file again changes nothing, and its first name stays. Throws an
// ObjectStoreError when the file cannot be stored; nothing was saved then.
export async function keepOriginal(
  services: ProjectServices, principal: Principal, input: { projectId: string; original: OriginalFile; mutationId?: string },
): Promise<MutationOutcome<KeptOriginal>> {
  const projectId = normalizedId(input.projectId);
  const { original, mutationId } = input;
  const requestHash = requestSha256(OPERATION, [projectId, original.sha256, original.fileName]);
  const request: RequestIdentity<KeptOriginal> = {
    principal,
    mutationId: mutationId ?? mutationIdFor(OPERATION, requestHash),
    operation: OPERATION,
    requestSha256: requestHash,
    parseValue: (raw) => KeptOriginalSchema.parse(raw),
  };
  const before = await readBeforeSaving(services.database, request, (sql) => readSavedVersion(sql, principal, projectId, null));
  if (before.status === 'settled') {
    return before.outcome;
  }
  // Compared with the newest deck. A newer one may be saved before the lock below is taken, but
  // then this is still the file that an earlier version of the project was read from.
  const check = checkOriginal(before.found.deckText, original);
  if (check.status === 'refused') {
    return check;
  }
  const { file } = check;
  const createdAt = services.clock.now();
  await uploadFiles(services, principal, [file]);
  return runMutation(services.database, services.clock, {
    ...request,
    lockProjectId: projectId,
    work: async (sql) => {
      await insertOriginal(sql, principal, { projectId, file, createdAt });
      return { status: 'done', projectId, value: { projectId, sha256: file.sha256 } };
    },
  });
}
