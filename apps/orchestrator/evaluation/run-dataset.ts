// Runs every case of a dataset through one gateway: brief, deck, plan, checks. A case that could
// not be run is kept in the results as such; it is neither a failed check nor left out.
import { runDirector } from '../director/director-graph.ts';
import { PlanError } from '../director/plan-errors.ts';
import { planDeck } from '../director/plan-deck.ts';
import { defaultPlanSettings } from '../director/plan-settings.ts';
import type { CaseEnding, CaseTracing, EvaluationTracing } from '../gateway/langfuse-run.ts';
import { GatewayError } from '../gateway/model-gateway.ts';
import type { ModelGateway } from '../gateway/model-gateway.ts';
import { createUsageLedger, withUsageLedger } from '../gateway/usage-ledger.ts';
import type { ModelCallRecord } from '../gateway/usage-ledger.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { deckOfCase } from './case-deck.ts';
import type { EvaluationCase } from './case-schema.ts';
import { acceptedDuration, checkPlanAgainstCase, durationTarget } from './checks.ts';
import type { CheckResult, DurationTarget } from './checks.ts';
import type { Dataset } from './load-dataset.ts';
import { permissionToRecordText } from './text-permission.ts';

export type CaseOutcome =
  | { status: 'checked'; plan: VideoPlan; target: DurationTarget; checks: CheckResult[] }
  | { status: 'could_not_run'; code: string; message: string };

export interface CaseRun {
  evaluationCase: EvaluationCase;
  outcome: CaseOutcome;
  // Every model request the case made, also when it could not be finished.
  calls: ModelCallRecord[];
}

// One case after another, so the results and the requests are always in the same order.
// `tracing` is null for a run that is not traced.
export async function runDataset(dataset: Dataset, gateway: ModelGateway, tracing: EvaluationTracing | null = null): Promise<CaseRun[]> {
  const runs: CaseRun[] = [];
  for (const evaluationCase of dataset.cases) {
    const caseTracing = tracing === null ? null : await startCaseTrace(tracing, dataset, evaluationCase);
    runs.push(await runCase(evaluationCase, gateway, caseTracing));
  }
  return runs;
}

function startCaseTrace(tracing: EvaluationTracing, dataset: Dataset, evaluationCase: EvaluationCase): Promise<CaseTracing> {
  const { manifest } = dataset;
  const facts = {
    datasetId: manifest.id,
    datasetVersion: manifest.version,
    caseId: evaluationCase.id,
    caseVersion: evaluationCase.version,
    needsHumanReader: evaluationCase.expected.needs_human_reader !== undefined,
  };
  return tracing.traceCase(facts, permissionToRecordText(evaluationCase));
}

export async function runCase(evaluationCase: EvaluationCase, gateway: ModelGateway, tracing: CaseTracing | null = null): Promise<CaseRun> {
  const ledger = createUsageLedger();
  const recorded = withUsageLedger(gateway, ledger);
  const outcome = await outcomeOf(evaluationCase, tracing === null ? recorded : tracing.traceGateway(recorded), tracing);
  await tracing?.finish(caseEnding(outcome));
  return { evaluationCase, outcome, calls: ledger.records };
}

// What a trace says about the outcome: a code, or which checks passed. No text.
function caseEnding(outcome: CaseOutcome): CaseEnding {
  if (outcome.status === 'could_not_run') {
    return { status: 'could_not_run', code: outcome.code };
  }
  const checks = Object.fromEntries(outcome.checks.map((result) => [result.check, result.outcome === 'passed']));
  return { status: 'checked', checks };
}

async function outcomeOf(evaluationCase: EvaluationCase, gateway: ModelGateway, tracing: CaseTracing | null): Promise<CaseOutcome> {
  try {
    const caseDeck = deckOfCase(evaluationCase);
    if (caseDeck.status === 'refused') {
      return { status: 'could_not_run', code: caseDeck.code, message: printableSentence(caseDeck.message) };
    }
    const { deck } = caseDeck;
    const settings = defaultPlanSettings(deck);
    // Both do the same work. Only the graph can show its steps in a trace.
    const plan = tracing === null ? await planDeck(deck, gateway, settings) : await runDirector(deck, gateway, settings, undefined, tracing);
    const target = acceptedDuration(await durationTarget(deck, settings), evaluationCase.expected.shortest_seconds);
    const checks = checkPlanAgainstCase(plan, evaluationCase, target);
    return { status: 'checked', plan, target, checks };
  } catch (error) {
    // Any error, so that one broken case never hides the results of the others.
    const message = error instanceof Error ? printableSentence(error.message) : 'an unexpected error';
    return { status: 'could_not_run', code: errorCode(error), message };
  }
}

// The planner wraps a scene's failure; the gateway's own code says more.
function errorCode(error: unknown): string {
  if (error instanceof PlanError) {
    return error.cause instanceof GatewayError ? error.cause.code : error.code;
  }
  return error instanceof GatewayError ? error.code : 'unexpected_error';
}
