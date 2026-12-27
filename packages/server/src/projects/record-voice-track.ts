// Saves a project's voice: voice.json and the sound it names, as the project's newest track.
import { z } from 'zod';
import { readBeforeSaving } from '../db/read-before-saving.ts';
import { mutationIdFor, requestSha256, runMutation } from '../db/run-mutation.ts';
import type { MutationOutcome, RequestIdentity } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import type { PreparedVoice } from './prepare-voice.ts';
import { uploadFiles } from './project-services.ts';
import type { ProjectServices } from './project-services.ts';
import { normalizedId } from './version-ref.ts';
import { findVoicePlace, insertVoiceTrack } from './voice-rows.ts';
import type { VoicePlace } from './voice-rows.ts';

const OPERATION = 'recordVoiceTrack';
const VoiceTrackRefSchema = z.object({ number: z.number().int(), id: z.string() });

export type VoiceTrackRef = z.output<typeof VoiceTrackRefSchema>;

export type VoiceToRecord = VoicePlace & { prepared: PreparedVoice; mutationId?: string };

// Makes no new version, so nobody's open edit becomes stale. Throws an ObjectStoreError when a
// file cannot be stored; nothing was saved then.
export async function recordVoiceTrack(services: ProjectServices, principal: Principal, input: VoiceToRecord): Promise<MutationOutcome<VoiceTrackRef>> {
  const { prepared } = input;
  const place: VoicePlace = {
    projectId: normalizedId(input.projectId),
    versionId: normalizedId(input.versionId),
    replaces: input.replaces === null ? null : normalizedId(input.replaces),
  };
  const { projectId, versionId, replaces } = place;
  // The track it replaces is part of the request: Ann, then Bob, then Ann again are three
  // requests. The files are too, because voice.json holds no hash of the word times.
  const files = JSON.stringify(prepared.files.map((file) => [file.path, file.sha256]));
  const requestHash = requestSha256(OPERATION, [projectId, versionId, replaces, prepared.voiceSha256, files]);
  const request: RequestIdentity<VoiceTrackRef> = {
    principal,
    mutationId: input.mutationId ?? mutationIdFor(OPERATION, requestHash),
    operation: OPERATION,
    requestSha256: requestHash,
    parseValue: (raw) => VoiceTrackRefSchema.parse(raw),
  };
  const before = await readBeforeSaving(services.database, request, (sql) => findVoicePlace(sql, principal, place));
  if (before.status === 'settled') {
    return before.outcome;
  }
  // Made here and not in `work`, which may run more than once.
  const id = services.ids.newId();
  const createdAt = services.clock.now();
  await uploadFiles(services, principal, prepared.files);
  return runMutation(services.database, services.clock, {
    ...request,
    lockProjectId: projectId,
    work: async (sql) => {
      const result = await findVoicePlace(sql, principal, place);
      if (result.status === 'refused') {
        return result;
      }
      const { versionNumber, trackNumber: number } = result.found;
      await insertVoiceTrack(sql, principal, { projectId, number, id, versionNumber, prepared, createdAt });
      return { status: 'done', projectId, value: { number, id } };
    },
  });
}
