// Saves a project's voice: voice.json and the sound it names, as the project's newest track.
import { z } from 'zod';
import { readBeforeSaving } from '../db/read-before-saving.ts';
import { mutationIdFor, requestSha256, runMutation, settleReceipt } from '../db/run-mutation.ts';
import type { MutationOutcome, RequestIdentity } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import type { PreparedVoice } from './prepare-voice.ts';
import { storeMissingFiles, uploadFiles, withStoredAgain } from './project-services.ts';
import type { ProjectServices, WithStoredAgain } from './project-services.ts';
import type { ProjectRefusal } from './refusals.ts';
import { normalizedId } from './version-ref.ts';
import { findVoicePlace, insertVoiceTrack } from './voice-rows.ts';
import type { VoicePlace } from './voice-rows.ts';

const OPERATION = 'recordVoiceTrack';
const VoiceTrackRefSchema = z.object({ number: z.number().int(), id: z.string() });

export type VoiceTrackRef = z.output<typeof VoiceTrackRefSchema>;

export type VoiceToRecord = VoicePlace & { prepared: PreparedVoice; mutationId?: string };

// How the request is remembered. A caller that notes `mutationId` before it records can ask
// settleVoiceTrack later what became of the voice.
export function voiceRequest(principal: Principal, input: VoiceToRecord): RequestIdentity<VoiceTrackRef> {
  const { projectId, versionId, replaces } = normalizedPlace(input);
  const { prepared } = input;
  // The track it replaces is part of the request: Ann, then Bob, then Ann again are three
  // requests. The files are too, because voice.json holds no hash of the word times.
  const files = JSON.stringify(prepared.files.map((file) => [file.path, file.sha256]));
  const requestHash = requestSha256(OPERATION, [projectId, versionId, replaces, prepared.voiceSha256, files]);
  return {
    principal,
    mutationId: input.mutationId ?? mutationIdFor(OPERATION, requestHash),
    operation: OPERATION,
    requestSha256: requestHash,
    parseValue: (raw) => VoiceTrackRefSchema.parse(raw),
  };
}

function normalizedPlace({ projectId, versionId, replaces }: VoicePlace): VoicePlace {
  return { projectId: normalizedId(projectId), versionId: normalizedId(versionId), replaces: replaces === null ? null : normalizedId(replaces) };
}

// Makes no new version, so nobody's open edit becomes stale. A repeated request saves nothing, but
// stores its files again when they are missing. Throws an ObjectStoreError when a file cannot be
// stored; this attempt saved nothing then.
export async function recordVoiceTrack(services: ProjectServices, principal: Principal, input: VoiceToRecord): Promise<MutationOutcome<WithStoredAgain<VoiceTrackRef>>> {
  const { prepared } = input;
  const place = normalizedPlace(input);
  const { projectId } = place;
  const request = voiceRequest(principal, input);
  const before = await readBeforeSaving(services.database, request, (sql) => findVoicePlace(sql, principal, place));
  if (before.status === 'settled') {
    const storedAgain = before.outcome.status === 'committed' ? await storeMissingFiles(services, principal, prepared.files) : [];
    return withStoredAgain(before.outcome, storedAgain);
  }
  // Made here and not in `work`, which may run more than once.
  const id = services.ids.newId();
  const createdAt = services.clock.now();
  await uploadFiles(services, principal, prepared.files);
  const outcome = await runMutation(services.database, services.clock, {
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
  // Every file was stored just now, whether it was missing or not.
  return withStoredAgain(outcome, []);
}

export type SettledVoice =
  | { status: 'saved'; track: VoiceTrackRef }
  | { status: 'not_saved' }
  | { status: 'refused'; refusal: ProjectRefusal }
  | { status: 'unavailable' };

// What became of a voice whose answer never arrived; see settleSave.
export async function settleVoiceTrack(services: ProjectServices, principal: Principal, noted: { projectId: string; mutationId: string }): Promise<SettledVoice> {
  const receipt = await settleReceipt(services.database, principal, { ...noted, operation: OPERATION });
  switch (receipt.status) {
    case 'found':
      return { status: 'saved', track: VoiceTrackRefSchema.parse(receipt.result) };
    case 'not_found':
      return { status: 'not_saved' };
    default:
      return receipt;
  }
}
