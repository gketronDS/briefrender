// After an accepted edit: what still describes the plan as it was before. Each thing gets one
// line. Nothing is deleted or changed here; the user decides when to make it again.
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { PlanEditResult, SceneChange } from '../../orchestrator/director/plan-edits.ts';
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import { readOptionalJson } from './edit-files.ts';

type EditedPlan = Extract<PlanEditResult, { status: 'edited' }>;

export async function editNotes(folder: string, before: VideoPlan, edited: EditedPlan, options: { reassemble: boolean; leaveOutKeptTiming?: boolean }): Promise<string[]> {
  const timingNote = options.reassemble ? skippedNote : oldTimingNote;
  // The update command has said it before the change, in words that do not speak of ops.
  const timedChanges = options.leaveOutKeptTiming === true ? [] : edited.sceneChanges;
  return [
    ...factCheckNotes(before, edited.plan),
    ...timedChanges.flatMap(timingNote),
    ...oldMovesNotes(before, edited),
    ...(await voiceNotes(folder, before, edited)),
    ...(await renderedFileNotes(folder, edited.plan.revision)),
  ];
}

function factCheckNotes(before: VideoPlan, after: VideoPlan): string[] {
  const wasCleared = before.fact_check !== null && after.fact_check === null;
  return wasCleared ? ['The fact check was cleared, because it describes the earlier plan; run check again.'] : [];
}

// Without --reassemble. The planner takes a scene's duration from its words, and its camera
// moves from its duration and elements, so new elements leave only the moves behind.
function oldTimingNote(change: SceneChange): string[] {
  const oldFields: string[] = [];
  if (change.textChanged && !change.setsDuration) {
    oldFields.push('duration');
  }
  if ((change.textChanged || change.elementsChanged) && !change.setsCameraMoves) {
    oldFields.push('camera moves');
  }
  if (oldFields.length === 0) {
    return [];
  }
  const fields = oldFields.join(' and ');
  return [`Scene ${quoted(change.sceneId)}: ${fields} still fit the earlier plan, because --reassemble was not used; set them in another edit.`];
}

// With --reassemble, which never overwrites what an op sets.
function skippedNote(change: SceneChange): string[] {
  const wouldReassemble = change.textChanged || change.elementsChanged;
  if (!wouldReassemble || (!change.setsDuration && !change.setsCameraMoves)) {
    return [];
  }
  const start = `Scene ${quoted(change.sceneId)} was not reassembled, because`;
  if (change.setsDuration && change.setsCameraMoves) {
    return [`${start} ops set its duration and camera moves.`];
  }
  if (change.setsDuration) {
    return [`${start} an op sets its duration; its camera moves are as they were.`];
  }
  return [`${start} an op sets its camera moves; its duration is as it was.`];
}

// The scenes whose duration an op really changed.
function newDurationIds(before: VideoPlan, edited: EditedPlan): Set<string> {
  const oldDurations = new Map(before.scenes.map((scene) => [scene.id, scene.duration]));
  const changed = edited.plan.scenes.filter((scene) => scene.duration !== oldDurations.get(scene.id));
  const changedIds = new Set(changed.map((scene) => scene.id));
  const setByOps = edited.sceneChanges.filter((change) => change.setsDuration && changedIds.has(change.sceneId));
  return new Set(setByOps.map((change) => change.sceneId));
}

// The two notes above speak of new words or elements. A duration on its own also leaves the
// camera moves behind, and --reassemble does not time them again.
function oldMovesNotes(before: VideoPlan, edited: EditedPlan): string[] {
  const durationIds = newDurationIds(before, edited);
  const durationOnly = edited.sceneChanges.filter((change) => {
    return durationIds.has(change.sceneId) && !change.textChanged && !change.elementsChanged && !change.setsCameraMoves;
  });
  return durationOnly.map((change) => `Scene ${quoted(change.sceneId)}: camera moves still fit the earlier duration; set them in another edit.`);
}

// The fields of voice.json that say which words a clip speaks, and who made it.
const VoiceEntrySchema = z.object({
  scene_id: z.string(),
  narration_sha256: z.string(),
  driver: z.string().optional(),
  voice: z.string().nullable().optional(),
});
type VoiceEntry = z.output<typeof VoiceEntrySchema>;
const VoiceFileSchema = z.object({ scenes: z.array(VoiceEntrySchema) });

async function voiceNotes(folder: string, before: VideoPlan, edited: EditedPlan): Promise<string[]> {
  const voiceFile = VoiceFileSchema.safeParse(await readOptionalJson(join(folder, 'voice.json')));
  const voiceEntries = voiceFile.success ? voiceFile.data.scenes : [];
  return [
    ...oldWordsNotes(voiceEntries, edited),
    ...overruledDurationNotes(voiceEntries, before, edited),
    ...oldVoiceNotes(voiceEntries, before, edited.plan),
  ];
}

// `render` takes a scene's length from its audio. Running `voice` again keeps a clip whose words
// have not changed, so that alone would not help.
function overruledDurationNotes(voiceEntries: VoiceEntry[], before: VideoPlan, edited: EditedPlan): string[] {
  const durationIds = newDurationIds(before, edited);
  const newWordsIds = new Set(edited.sceneChanges.filter((change) => change.textChanged).map((change) => change.sceneId));
  const notes: string[] = [];
  for (const entry of voiceEntries.filter((candidate) => durationIds.has(candidate.scene_id))) {
    const isSilence = entry.driver === 'silence';
    // New words make a new silence, which has the new duration.
    if (isSilence && newWordsIds.has(entry.scene_id)) {
      continue;
    }
    const advice = isSilence ? 'delete voice.json and run voice again' : 'make a recording of that length and run voice again';
    notes.push(
      `Scene ${quoted(entry.scene_id)}: the new duration was stored, but the video will not show it, because the audio in voice.json ` +
        `sets the length of the scene; render with --no-voice, or ${advice}.`,
    );
  }
  return notes;
}

// Only the `say` driver speaks with the plan's voice_id.
function oldVoiceNotes(voiceEntries: VoiceEntry[], before: VideoPlan, after: VideoPlan): string[] {
  const hasOldVoice = voiceEntries.some((entry) => entry.driver === 'say' && entry.voice !== after.voice_id);
  const isStale = before.voice_id !== after.voice_id && hasOldVoice;
  return isStale ? ['The audio in voice.json was not made with the new voice_id; run voice again.'] : [];
}

// The `files` driver uses the person's own recordings. For those `voice` is the wrong advice: with
// `say` or `silence` it would take every one of them out of the video. A recording made in the script
// editor is used at once; a file that a person put in voice/ has no take, and `voice` must read it again.
function oldWordsAdvice(entry: VoiceEntry): string {
  return entry.driver === 'files'
    ? 'your recording speaks the earlier words; record it again (for a file that you put in voice/ yourself, then run voice --driver files), ' +
      'or use its take again in the script editor if it still fits.'
    : 'the audio in voice.json speaks the earlier words; run voice again.';
}

function oldWordsNotes(voiceEntries: VoiceEntry[], edited: EditedPlan): string[] {
  const entries = new Map(voiceEntries.map((entry) => [entry.scene_id, entry]));
  const editedTextIds = new Set(edited.sceneChanges.filter((change) => change.textChanged).map((change) => change.sceneId));

  const notes: string[] = [];
  for (const scene of edited.plan.scenes.filter((candidate) => editedTextIds.has(candidate.id))) {
    if (scene.narration.audio !== null) {
      notes.push(`Scene ${quoted(scene.id)}: narration.audio in plan.json speaks the earlier words; record it again.`);
    }
    const entry = entries.get(scene.id);
    const narrationHash = createHash('sha256').update(scene.narration.text).digest('hex');
    if (entry !== undefined && entry.narration_sha256 !== narrationHash) {
      notes.push(`Scene ${quoted(scene.id)}: ${oldWordsAdvice(entry)}`);
    }
  }
  return notes;
}

const RENDERED_FILES = ['video.mp4', 'manifest.json', 'captions.vtt', 'captions.srt', 'render-report.json'];
const ManifestRevisionSchema = z.object({ plan_revision: z.number().int() });

// `render` writes these files together, and only the manifest records the plan's revision. Any
// other revision counts, a higher one too: a new plan starts again at 0.
async function renderedFileNotes(folder: string, planRevision: number): Promise<string[]> {
  const manifest = ManifestRevisionSchema.safeParse(await readOptionalJson(join(folder, 'manifest.json')));
  if (!manifest.success || manifest.data.plan_revision === planRevision) {
    return [];
  }
  const notes: string[] = [];
  for (const name of RENDERED_FILES) {
    if (await exists(join(folder, name))) {
      notes.push(`${name} was made from revision ${manifest.data.plan_revision} of the plan; run render again.`);
    }
  }
  return notes;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}
