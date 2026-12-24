// The VideoPlan contract: the document the planning step produces from a Deck.
// Mirrors the Python reference (shared_types/contract.py:120-163). Like the Deck contract,
// field names stay snake_case (the on-disk format) and every object is "loose" so unknown
// keys from a newer writer survive a read and write (the reference's extra="allow").
import { z } from 'zod';
import { AssetRefSchema, BBoxSchema, VisualElementSchema, checkSchemaVersion } from './deck.ts';

// `kind` stays an open string ("hold", "cut", "pan", "zoom_in", "zoom_out" today).
export const CameraMoveSchema = z.looseObject({
  kind: z.string(),
  // The element the camera targets; null for a move on the whole frame.
  element_id: z.string().nullable().default(null),
  // A region that overrides the element's own bbox.
  bbox: BBoxSchema.nullable().default(null),
  // Seconds from the start of the scene.
  start: z.number(),
  duration: z.number(),
});

export const NarrationSchema = z.looseObject({
  text: z.string(),
  // Ids of the evidence spans that ground this text.
  evidence_refs: z.array(z.string()).default([]),
  // Measured after speech synthesis; null until then.
  duration: z.number().nullable().default(null),
  audio: AssetRefSchema.nullable().default(null),
});

export const SceneSchema = z.looseObject({
  id: z.string(),
  source_unit_id: z.string(),
  background: AssetRefSchema.nullable().default(null),
  // The elements featured in this scene.
  element_ids: z.array(z.string()).default([]),
  narration: NarrationSchema,
  focus_order: z.array(CameraMoveSchema).default([]),
  duration: z.number(),
});

export const FactCheckReportSchema = z.looseObject({
  // The older pipeline's verdict. It can be true when nothing was compared, so other code
  // should read `summary.failures` instead (StoredFactCheckSchema in fact-check.ts).
  passed: z.boolean(),
  unsupported_claims: z.array(z.record(z.string(), z.unknown())).default([]),
  questions: z.array(z.record(z.string(), z.unknown())).default([]),
});

export const VideoPlanSchema = z.looseObject({
  schema_version: z.number().int().default(1),
  revision: z.number().int().default(0),
  id: z.string(),
  job_id: z.string(),
  deck_id: z.string(),
  // In playback order.
  scenes: z.array(SceneSchema),
  // The deck-level narrative spine.
  outline: z.string().default(''),
  voice_id: z.string().nullable().default(null),
  resolution: z.tuple([z.number().int(), z.number().int()]).default([1920, 1080]),
  total_duration: z.number(),
  fact_check: FactCheckReportSchema.nullable().default(null),
  // A copy of the featured elements, so the plan is self-contained.
  elements: z.record(z.string(), VisualElementSchema).default({}),
});

export type CameraMove = z.output<typeof CameraMoveSchema>;
export type Narration = z.output<typeof NarrationSchema>;
export type Scene = z.output<typeof SceneSchema>;
export type FactCheckReport = z.output<typeof FactCheckReportSchema>;
export type VideoPlan = z.output<typeof VideoPlanSchema>;

// Reads a VideoPlan from parsed JSON, with the same version rule as parseDeck.
export function parseVideoPlan(raw: unknown): VideoPlan {
  checkSchemaVersion(raw);
  return VideoPlanSchema.parse(raw);
}

// The reference keeps plan notes under an extra key called `notes` (it has no field for
// them). Because the key is not in the schema, it is checked here, when it is read.
export function planNotes(plan: VideoPlan): string[] {
  const recorded = plan.notes;
  if (recorded === undefined) {
    return [];
  }
  return z.array(z.string()).parse(recorded);
}
