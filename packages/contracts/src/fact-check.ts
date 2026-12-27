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

// Why the `check` command does not call its result a pass.
export const CheckFailureSchema = z.enum([
  // An unsupported claim, or too few facts stated: the report's own `passed` is false.
  'not_passed',
  // No sentence was audited and no question could be answered, in the whole plan.
  'nothing_compared',
  // The plan's copy of the evidence is not what its deck holds.
  'evidence_differs',
]);

// What the `check` command adds beside the report: how much of the plan was compared.
// `passed` alone cannot tell "compared and fine" from "never compared".
export const CheckSummarySchema = z.looseObject({
  // Empty when the command succeeds. Read this rather than `passed`.
  failures: z.array(CheckFailureSchema),
  scenes: z.number().int(),
  scenes_compared: z.number().int(),
  // The ids of the other scenes: nothing in their narration was compared with anything.
  scenes_not_compared: z.array(z.string()),
  sentences_audited: z.number().int(),
  questions_asked: z.number().int(),
  questions_answered: z.number().int(),
  // Questions about evidence without a letter or digit, such as an empty table cell. No
  // narration can answer them, and they count as unanswered in the pass rate.
  questions_unanswerable: z.number().int(),
  // Ids of the elements whose copy in the plan differs from the deck or is missing, and of those whose
  // evidence the deck has nothing to compare with.
  elements_differing: z.array(z.string()),
  elements_not_compared: z.array(z.string()),
});

export const StoredFactCheckSchema = NarrationFactCheckSchema.extend({ summary: CheckSummarySchema });

export type CheckFailure = z.output<typeof CheckFailureSchema>;
export type CheckSummary = z.output<typeof CheckSummarySchema>;
export type StoredFactCheck = z.output<typeof StoredFactCheckSchema>;
export type UnsupportedClaim = z.output<typeof UnsupportedClaimSchema>;
export type FactQuestion = z.output<typeof FactQuestionSchema>;
export type NarrationFactCheck = z.output<typeof NarrationFactCheckSchema>;
