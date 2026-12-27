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

export async function editNotes(folder: string, before: VideoPlan, edited: EditedPlan, options: { reassemble: boolean }): Promise<string[]> {
  const timingNote = options.reassemble ? skippedNote : oldTimingNote;
  return [
    ...factCheckNotes(before, edited.plan),
    ...edited.sceneChanges.flatMap(timingNote),
    ...(await voiceNotes(folder, edited)),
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

// The two fields of voice.json that say which words a clip speaks.
const VoiceFileSchema = z.object({ scenes: z.array(z.object({ scene_id: z.string(), narration_sha256: z.string() })) });

async function voiceNotes(folder: string, edited: EditedPlan): Promise<string[]> {
  const voiceFile = VoiceFileSchema.safeParse(await readOptionalJson(join(folder, 'voice.json')));
  const voiceEntries = voiceFile.success ? voiceFile.data.scenes : [];
  const spokenHashes = new Map(voiceEntries.map((entry) => [entry.scene_id, entry.narration_sha256]));
  const editedTextIds = new Set(edited.sceneChanges.filter((change) => change.textChanged).map((change) => change.sceneId));

  const notes: string[] = [];
  for (const scene of edited.plan.scenes.filter((candidate) => editedTextIds.has(candidate.id))) {
    if (scene.narration.audio !== null) {
      notes.push(`Scene ${quoted(scene.id)}: narration.audio in plan.json speaks the earlier words; record it again.`);
    }
    const spokenHash = spokenHashes.get(scene.id);
    const narrationHash = createHash('sha256').update(scene.narration.text).digest('hex');
    if (spokenHash !== undefined && spokenHash !== narrationHash) {
      notes.push(`Scene ${quoted(scene.id)}: the audio in voice.json speaks the earlier words; run voice again.`);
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
