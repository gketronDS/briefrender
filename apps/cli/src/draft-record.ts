// What `plan` leaves in the job folder for `check`, `render` and a paid `voice` run, so that they
// can add to the trace of the run that wrote the plan. trace-draft.json says which trace that is
// and holds a fingerprint of each sentence of the draft; trace-renders.json counts the recorded
// renders.
//
// The fingerprints and scene ids stay in this file. Only what `planTrace` holds, and the
// numbers of draft-comparison.ts, go to the tracking server.
//
// Nothing here ever fails: a file that cannot be used means that nothing is recorded.
import { rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { readFileSafely } from '../../media-executor/src/brief-deck/safe-file.ts';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { TABLE_SUMMARY_PROMPT_ID } from '../../orchestrator/director/annotate.ts';
import { CHART_ONELINER_PROMPT_ID } from '../../orchestrator/director/annotate-chart.ts';
import { draftScenes } from '../../orchestrator/director/draft-comparison.ts';
import type { DraftScene } from '../../orchestrator/director/draft-comparison.ts';
import { NARRATION_PROMPT_ID } from '../../orchestrator/director/narrate.ts';
import { OUTLINE_PROMPT_ID } from '../../orchestrator/director/outline.ts';
import type { PlanTrace } from '../../orchestrator/gateway/langfuse-run.ts';
import { ExperimentAttemptSchema } from './experiment-files.ts';

export const DRAFT_FILE = 'trace-draft.json';
export const RENDER_COUNT_FILE = 'trace-renders.json';

// A fingerprint takes about 20 bytes, so this is room for some 50,000 sentences.
const MAX_DRAFT_FILE_BYTES = 1_000_000;
const MAX_COUNT_FILE_BYTES = 1_000;
// Beyond this the count in the file is not one that this program wrote.
const MAX_RENDER_COUNT = 1_000_000;

// Everything that goes to the server must have a form that has no room for words. An id of
// zeros only is not valid in OpenTelemetry.
const TraceIdSchema = z.string().regex(/^(?!0{32}$)[0-9a-f]{32}$/);
const SpanIdSchema = z.string().regex(/^(?!0{16}$)[0-9a-f]{16}$/);
const PromptSchema = z.object({
  id: z.enum([TABLE_SUMMARY_PROMPT_ID, CHART_ONELINER_PROMPT_ID, OUTLINE_PROMPT_ID, NARRATION_PROMPT_ID]),
  version: z.string().regex(/^\d{1,4}(\.\d{1,4}){0,2}$/),
});

const DraftFileSchema = z.object({
  trace_id: TraceIdSchema,
  root_span_id: SpanIdSchema,
  session_id: z.uuidv4(),
  environment: z.enum(['stand-in', 'paid']),
  // Damaged labels are left out, and the rest of the file can still be used.
  experiment_attempt: ExperimentAttemptSchema.optional().catch(undefined),
  prompts: z.array(PromptSchema).refine((prompts) => new Set(prompts.map(({ id }) => id)).size === prompts.length),
  drafted_at: z.iso.datetime(),
  revision: z.number().int(),
  scenes: z.array(z.object({ id: z.string(), fingerprints: z.array(z.string().regex(/^[0-9a-f]{16}$/)) })),
});

const RenderCountSchema = z.object({ trace_id: TraceIdSchema, renders: z.number().int().min(1).max(MAX_RENDER_COUNT) });

export interface DraftRecord {
  planTrace: PlanTrace;
  draftedAt: Date;
  // The plan's revision when it was drafted; each edit adds one.
  revision: number;
  scenes: DraftScene[];
}

type DraftedPlan = Parameters<typeof draftScenes>[0] & { revision: number };

// Called when a traced run has written `plan`, while the plan lock is held.
export async function rememberDraft(folder: string, plan: DraftedPlan, planTrace: PlanTrace): Promise<void> {
  const content: z.input<typeof DraftFileSchema> = {
    trace_id: planTrace.traceId,
    root_span_id: planTrace.rootSpanId,
    session_id: planTrace.sessionId,
    environment: planTrace.environment,
    experiment_attempt: planTrace.experimentAttempt,
    // A prompt this file does not know, such as a new one, is left out; it would make the whole
    // file unusable.
    prompts: planTrace.prompts.map((prompt) => PromptSchema.safeParse(prompt).data).filter((prompt) => prompt !== undefined),
    drafted_at: new Date().toISOString(),
    revision: plan.revision,
    scenes: draftScenes(plan),
  };
  await writeQuietly(join(folder, DRAFT_FILE), content);
}

// Called before any run, traced or not, writes a new plan: the earlier draft is not the origin
// of that plan. A link is removed itself, not what it leads to.
export async function forgetDraft(folder: string): Promise<void> {
  await rm(join(folder, DRAFT_FILE), { force: true }).catch(() => {});
}

// Called when a plan that was made in one folder has been put into another, where forgetDraft
// was called before. Moves nothing when the plan's run was not recorded.
export async function moveDraft(fromFolder: string, toFolder: string): Promise<void> {
  await rename(join(fromFolder, DRAFT_FILE), join(toFolder, DRAFT_FILE)).catch(() => {});
}

export async function readDraft(folder: string): Promise<DraftRecord | null> {
  const content = await readQuietly(join(folder, DRAFT_FILE), DraftFileSchema, MAX_DRAFT_FILE_BYTES);
  if (content === null) {
    return null;
  }
  const { trace_id: traceId, root_span_id: rootSpanId, session_id: sessionId, environment, prompts } = content;
  const experimentAttempt = content.experiment_attempt;
  const experimentFacts = experimentAttempt === undefined ? {} : { experimentAttempt };
  return {
    planTrace: { traceId, rootSpanId, sessionId, environment, prompts, ...experimentFacts },
    draftedAt: new Date(content.drafted_at),
    revision: content.revision,
    scenes: content.scenes,
  };
}

// 1 for the first recorded render of the plan run, then 2, and so on. The count has a file of
// its own, so that a render never writes the file that a plan run may be replacing.
export async function nextRenderNumber(folder: string, traceId: string): Promise<number> {
  const path = join(folder, RENDER_COUNT_FILE);
  const earlier = await readQuietly(path, RenderCountSchema, MAX_COUNT_FILE_BYTES);
  const isSameRun = earlier?.trace_id === traceId;
  const renderNumber = isSameRun ? earlier.renders + 1 : 1;
  await writeQuietly(path, { trace_id: traceId, renders: renderNumber });
  return renderNumber;
}

async function readQuietly<T>(path: string, schema: z.ZodType<T>, maxBytes: number): Promise<T | null> {
  try {
    const reading = await readFileSafely(path, { maxBytes, refuseSymlink: true });
    if (reading.status !== 'read') {
      return null;
    }
    return schema.parse(JSON.parse(new TextDecoder().decode(reading.bytes)));
  } catch {
    // Damaged. JSON.parse and zod can also run out of stack on lists nested very deeply.
    return null;
  }
}

async function writeQuietly(path: string, content: unknown): Promise<void> {
  try {
    await writeFileAtomically(path, `${JSON.stringify(content)}\n`);
  } catch {
    // For example a full disk or a folder in the file's place.
  }
}
