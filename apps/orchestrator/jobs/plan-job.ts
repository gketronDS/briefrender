// Writes the plan of a saved project as a background job: it goes on when the page is closed,
// and another worker can take over without paying again for what was answered.
import { z } from 'zod';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { ConnectionLostError } from '../../../packages/server/src/db/database.ts';
import { findReceipt } from '../../../packages/server/src/db/run-mutation.ts';
import type { ClaimedJob, JobProgress, JobResult } from '../../../packages/server/src/jobs/job-types.ts';
import { startJob } from '../../../packages/server/src/jobs/request-job.ts';
import { JobFailure } from '../../../packages/server/src/jobs/worker.ts';
import type { JobHandler, JobTools } from '../../../packages/server/src/jobs/worker.ts';
import type { Principal } from '../../../packages/server/src/ports.ts';
import { pptxSourceSha256 } from '../../../packages/server/src/projects/deck-files.ts';
import { sha256Hex } from '../../../packages/server/src/projects/document-text.ts';
import { openProject } from '../../../packages/server/src/projects/open-project.ts';
import type { OpenedProject } from '../../../packages/server/src/projects/open-project.ts';
import { prepareNextPlan } from '../../../packages/server/src/projects/prepare-version.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import type { ProjectRefusal } from '../../../packages/server/src/projects/refusals.ts';
import { saveVersion } from '../../../packages/server/src/projects/save-version.ts';
import { NextVersionRefSchema } from '../../../packages/server/src/projects/version-ref.ts';
import type { NextVersionRef } from '../../../packages/server/src/projects/version-ref.ts';
import { runDirector, tracingVariablesSet } from '../director/director-graph.ts';
import type { DirectorStep } from '../director/director-graph.ts';
import { PlanError } from '../director/plan-errors.ts';
import { defaultPlanSettings } from '../director/plan-settings.ts';
import type { PlanSettings } from '../director/plan-settings.ts';
import { previewPlanRun } from '../director/preview.ts';
import type { RunPreview } from '../director/preview.ts';
import { withBudgetGuard } from '../gateway/budget-guard.ts';
import { withDurableCalls } from '../gateway/durable-gateway.ts';
import { GatewayError } from '../gateway/model-gateway.ts';
import type { ModelGateway } from '../gateway/model-gateway.ts';

export const PLAN_JOB = 'plan';

const PlannedVersionSchema = z.object({ versionNumber: z.number().int().positive() });
const PlanJobInputSchema = PlannedVersionSchema.extend({
  // Of the preview that the person approved. It covers the deck, the prompts and the prices.
  previewDigest: z.string(),
});
type PlanJobInput = z.infer<typeof PlanJobInputSchema>;

export interface PlanToStart extends PlanJobInput {
  projectId: string;
  // The id of the shown price is a good choice: one approval then starts one job.
  requestId: string;
}

export type StartPlanResult = JobResult | { status: 'refused'; refusal: ProjectRefusal | { code: 'price_changed'; message: string } };

const PRICE_CHANGED = {
  code: 'price_changed',
  message: 'The deck, the prompts or the prices have changed since the price was shown. Nothing was sent. Look at the new price first.',
} as const;

export const PLAN_WAS_EDITED = {
  code: 'plan_was_edited',
  message: 'This plan holds changes that a person made, and a new plan would replace them. Nothing was sent.',
} as const;

// Failures that come back however often the job is resumed. Only a new job can help.
export const NEEDS_NEW_JOB: ReadonlySet<string> = new Set([PLAN_WAS_EDITED.code, PRICE_CHANGED.code, 'stale_version']);

// A page should ask this before it shows a price; the job itself refuses such a plan too.
export function hasEditedPlan({ planText }: Pick<OpenedProject, 'planText'>): boolean {
  return planText !== null && parseVideoPlan(JSON.parse(planText)).revision > 0;
}

// The most it can cost to plan this version. Sends nothing.
export async function previewPlanJob(deckText: string): Promise<RunPreview> {
  const deck = parseDeck(JSON.parse(deckText));
  return previewPlanRun(deck, defaultPlanSettings(deck));
}

// The approval is the digest. The limits of the job are worked out here from the same preview,
// so no caller can start one with a limit that the person has not seen.
export async function startPlanJob(services: ProjectServices, principal: Principal, input: PlanToStart): Promise<StartPlanResult> {
  const { projectId, versionNumber, previewDigest, requestId } = input;
  const opened = await openProject(services, principal, { projectId, versionNumber });
  if (opened.status === 'refused') {
    return opened;
  }
  const preview = await previewPlanJob(opened.project.deckText);
  if (preview.digest !== previewDigest) {
    return { status: 'refused', refusal: PRICE_CHANGED };
  }
  const jobInput: PlanJobInput = { versionNumber, previewDigest };
  const budget = { maxCostUsd: preview.maxCostUsd, maxRequests: preview.maxRequests };
  return startJob(services.database, services.ids, principal, { kind: PLAN_JOB, projectId, input: jobInput, requestId, budget });
}

// `openGateway` gives the paid model service. It is asked for only when a job needs it.
export function planJobHandler(services: ProjectServices, openGateway: () => ModelGateway): JobHandler {
  return planningHandler(services, async (job, tools, deck) => {
    const { previewDigest } = PlanJobInputSchema.parse(job.input);
    if ((await previewPlanRun(deck, defaultPlanSettings(deck))).digest !== previewDigest) {
      throw new JobFailure(PRICE_CHANGED.code, [PRICE_CHANGED.message]);
    }
    return writePaidPlan(job, tools, deck, openGateway());
  });
}

type PlanWriter = (job: ClaimedJob, tools: JobTools, deck: Deck) => Promise<VideoPlan>;

// What is the same for every kind of plan: which version it is for, and saving it only once.
export function planningHandler(services: ProjectServices, write: PlanWriter): JobHandler {
  return async (job, tools) => {
    refuseForeignTracing();
    const mutationId = `job:${job.jobId}`;
    // A worker may have died between saving the plan and ending the job.
    const earlier = await findReceipt(services.database, job.principal, mutationId);
    if (earlier !== null) {
      return NextVersionRefSchema.parse(earlier.result);
    }
    const project = await openForPlanning(services, job);
    const plan = await write(job, tools, parseDeck(JSON.parse(project.deckText)));
    // Another worker may have the job by now. The answers are kept, so stopping here costs nothing.
    tools.signal.throwIfAborted();
    return savePlan(services, job, project, plan, mutationId);
  };
}

// The graph would send the deck's text to LangSmith when one of these variables is set.
function refuseForeignTracing(): void {
  const names = tracingVariablesSet(process.env);
  if (names.length > 0) {
    throw new JobFailure('foreign_tracing', [`Planning is off while ${names.join(', ')} is set where the work is done: it would send the deck's text to LangSmith. Nothing was sent.`]);
  }
}

// Everything that could make a paid plan useless is checked before the first request.
async function openForPlanning(services: ProjectServices, job: ClaimedJob): Promise<OpenedProject> {
  const { versionNumber } = PlannedVersionSchema.parse(job.input);
  const opened = await openProject(services, job.principal, { projectId: job.projectId ?? '', versionNumber });
  if (opened.status === 'refused') {
    throw new JobFailure(opened.refusal.code, [opened.refusal.message]);
  }
  const { project } = opened;
  if (project.headVersion !== versionNumber) {
    throw new JobFailure('stale_version', ['The project was changed after this was started, so no plan was written for the older version.']);
  }
  if (hasEditedPlan(project)) {
    throw new JobFailure(PLAN_WAS_EDITED.code, [PLAN_WAS_EDITED.message]);
  }
  return project;
}

async function writePaidPlan(job: ClaimedJob, tools: JobTools, deck: Deck, paid: ModelGateway): Promise<VideoPlan> {
  // The record counts what every attempt has spent. The guard inside it stops a run whose
  // replies cost more than was thought possible, and refuses a request that is too large.
  const gateway = withDurableCalls(withBudgetGuard(paid, job.budget), tools.calls, tools.signal);
  try {
    return await directWithProgress(deck, gateway, defaultPlanSettings(deck), tools);
  } finally {
    await gateway.allSettled();
  }
}

// Runs the planner, shows its steps, and turns its refusals into sentences for the person.
export async function directWithProgress(deck: Deck, gateway: ModelGateway, settings: PlanSettings, { report }: JobTools): Promise<VideoPlan> {
  const done: DirectorStep[] = [];
  report(progressAfter(done));
  try {
    return await runDirector(deck, gateway, settings, (step) => {
      done.push(step);
      report(progressAfter(done));
    });
  } catch (error) {
    const isExpected = error instanceof PlanError || error instanceof GatewayError;
    if (!isExpected || hasForeignCause(error)) {
      throw error;
    }
    throw new JobFailure(error.code, [error.message]);
  }
}

// The planner wraps whatever went wrong while narrating in a PlanError. Only what the gateway
// reports has a sentence that is meant for the person.
function hasForeignCause(error: PlanError | GatewayError): boolean {
  return error instanceof PlanError && error.cause !== undefined && !(error.cause instanceof GatewayError) && !(error.cause instanceof PlanError);
}

const STEP_LABELS: Readonly<Record<DirectorStep, string>> = {
  annotate: 'Read the charts and tables',
  outline: 'Choose the story',
  narrate: 'Write the narration',
  assemble: 'Put the plan together',
};

function progressAfter(done: readonly DirectorStep[]): JobProgress {
  const steps = Object.entries(STEP_LABELS).map(([, label], index) => {
    const state = index < done.length ? 'done' as const : index === done.length ? 'running' as const : 'waiting' as const;
    return { label, state };
  });
  return { steps, detail: null };
}

async function savePlan(services: ProjectServices, job: ClaimedJob, project: OpenedProject, plan: VideoPlan, mutationId: string): Promise<NextVersionRef> {
  const { projectId, versionId: expectedVersionId } = project.version;
  const deck = parseDeck(JSON.parse(project.deckText));
  const saved = { deckText: project.deckText, deckSha256: sha256Hex(project.deckText), deckId: deck.id, sourceSha256: pptxSourceSha256(deck.source) };
  const next = prepareNextPlan(saved, plan);
  if (next.status === 'refused') {
    throw new JobFailure(next.refusal.code, [next.refusal.message]);
  }
  const outcome = await saveVersion(services, job.principal, { projectId, expectedVersionId, prepared: next.prepared, mutationId });
  switch (outcome.status) {
    case 'committed':
      return outcome.value;
    case 'refused':
      if (outcome.refusal.code === 'nothing_changed') {
        // The project has this very plan already, which is what was asked for.
        return { ...project.version, planRevision: next.prepared.planRevision };
      }
      throw new JobFailure(outcome.refusal.code, [outcome.refusal.message]);
    case 'unavailable':
    case 'unknown':
      // The next attempt finds the receipt, or saves the same plan from the same answers.
      throw new ConnectionLostError('The plan could not be saved.', outcome.status === 'unknown');
  }
}
