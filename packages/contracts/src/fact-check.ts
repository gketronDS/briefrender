// The exact shape of what the fact check writes into a plan's `fact_check`.
// `FactCheckReportSchema` in video-plan.ts accepts any record in both lists, because a plan
// may carry a report from another writer. This file names the fields that this product's own
// check writes (the same ones the Python reference's `check_plan` writes), for code that
// builds or reads such a report. A report of this shape is always accepted by the loose one.
import { z } from 'zod';

// One narration sentence that no evidence in the plan supports.
export const UnsupportedClaimSchema = z.looseObject({
  scene_id: z.string(),
  // The sentence itself.
  claim: z.string(),
  reason: z.string(),
});

// One fact of the evidence, and whether the narration states it.
export const FactQuestionSchema = z.looseObject({
  question: z.string(),
  // The evidence text that answers the question.
  expected: z.string(),
  // The answer found in the narration: `expected` again when it was found, else ''.
  answered: z.string(),
  correct: z.boolean(),
  span_id: z.string(),
  // The first scene that features the evidence; only its narration is searched.
  scene_id: z.string(),
});

export const NarrationFactCheckSchema = z.looseObject({
  passed: z.boolean(),
  unsupported_claims: z.array(UnsupportedClaimSchema),
  questions: z.array(FactQuestionSchema),
});

export type UnsupportedClaim = z.output<typeof UnsupportedClaimSchema>;
export type FactQuestion = z.output<typeof FactQuestionSchema>;
export type NarrationFactCheck = z.output<typeof NarrationFactCheckSchema>;
