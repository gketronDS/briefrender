// Makes a project from a checked deck and plan: the project, its deck and version 1.
import { readBeforeSaving } from '../db/read-before-saving.ts';
import { mutationIdFor, requestSha256, runMutation } from '../db/run-mutation.ts';
import type { MutationOutcome, MutationRequest } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import { insertDeck, insertVersion } from './insert-version.ts';
import { readProjectName } from './names.ts';
import { checkOriginal } from './original-file.ts';
import type { OriginalFile } from './original-file.ts';
import { insertOriginal } from './original-rows.ts';
import type { PreparedVersion } from './prepare-version.ts';
import { uploadFiles } from './project-services.ts';
import type { ProjectServices } from './project-services.ts';
import { VersionRefSchema } from './version-ref.ts';
import type { VersionRef } from './version-ref.ts';

const OPERATION = 'createProject';

export interface NewProject {
  name: string;
  prepared: PreparedVersion;
  // The PowerPoint file the deck was read from, or null when it is not kept.
  original: OriginalFile | null;
  // Left out, it is derived from the content: the same content under the same name is the same
  // project, and a second copy needs another name. The original is part of the content,
  // but its file name is not.
  mutationId?: string;
}

// Throws an ObjectStoreError when a file cannot be stored; nothing was saved then.
export async function createProject(services: ProjectServices, principal: Principal, input: NewProject): Promise<MutationOutcome<VersionRef>> {
  const nameResult = readProjectName(input.name);
  if (nameResult.status === 'refused') {
    return nameResult;
  }
  const { name } = nameResult;
  const { prepared } = input;
  const originalCheck = input.original === null ? null : checkOriginal(prepared.deckText, input.original);
  if (originalCheck?.status === 'refused') {
    return originalCheck;
  }
  const original = originalCheck?.file ?? null;
  // The original counts by its content. Its file name does not: a second download of the same file
  // is often called "review (1).pptx", and that must not make a second project.
  const requestHash = requestSha256(OPERATION, [name, prepared.deckSha256, prepared.planSha256, original?.sha256 ?? null]);
  // Made here and not in `work`, which may run more than once.
  const version: VersionRef = { projectId: services.ids.newId(), versionNumber: 1, versionId: services.ids.newId() };
  const createdAt = services.clock.now();
  const request: MutationRequest<VersionRef> = {
    principal,
    mutationId: input.mutationId ?? mutationIdFor(OPERATION, requestHash),
    operation: OPERATION,
    requestSha256: requestHash,
    lockProjectId: null,
    parseValue: (raw) => VersionRefSchema.parse(raw),
    work: async (sql) => {
      await sql.query(
        `INSERT INTO projects (workspace_id, id, name, head_version, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $5)`,
        [principal.workspaceId, version.projectId, name, version.versionNumber, createdAt],
      );
      await insertDeck(sql, principal, { projectId: version.projectId, prepared, createdAt });
      await insertVersion(sql, principal, {
        projectId: version.projectId,
        number: version.versionNumber,
        id: version.versionId,
        reason: 'created',
        deckSha256: prepared.deckSha256,
        planSha256: prepared.planSha256,
        planRevision: prepared.planRevision,
        planText: prepared.planText,
        editRequest: null,
        changedPaths: [],
        createdAt,
      });
      if (original !== null) {
        await insertOriginal(sql, principal, { projectId: version.projectId, file: original, createdAt });
      }
      return { status: 'done', projectId: version.projectId, value: version };
    },
  };
  const before = await readBeforeSaving(services.database, request, async () => ({ status: 'found', found: null }));
  if (before.status === 'settled') {
    return before.outcome;
  }
  await uploadFiles(services, principal, original === null ? prepared.files : [...prepared.files, original]);
  return runMutation(services.database, services.clock, request);
}
