// Runs every case of a dataset through one gateway: brief, deck, plan, checks. A case that could
// not be run is kept in the results as such; it is neither a failed check nor left out.
import { PlanError } from '../director/plan-errors.ts';
import { planDeck } from '../director/plan-deck.ts';
import { defaultPlanSettings } from '../director/plan-settings.ts';
import { GatewayError } from '../gateway/model-gateway.ts';
import type { ModelGateway } from '../gateway/model-gateway.ts';
import { createUsageLedger, withUsageLedger } from '../gateway/usage-ledger.ts';
import type { ModelCallRecord } from '../gateway/usage-ledger.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { deckOfCase } from './case-deck.ts';
import type { EvaluationCase } from './case-schema.ts';
import { checkPlanAgainstCase, durationTarget } from './checks.ts';
import type { CheckResult, DurationTarget } from './checks.ts';
import type { Dataset } from './load-dataset.ts';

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
export async function runDataset(dataset: Dataset, gateway: ModelGateway): Promise<CaseRun[]> {
  const runs: CaseRun[] = [];
  for (const evaluationCase of dataset.cases) {
    runs.push(await runCase(evaluationCase, gateway));
  }
  return runs;
}

export async function runCase(evaluationCase: EvaluationCase, gateway: ModelGateway): Promise<CaseRun> {
  const ledger = createUsageLedger();
  const outcome = await outcomeOf(evaluationCase, withUsageLedger(gateway, ledger));
  return { evaluationCase, outcome, calls: ledger.records };
}

async function outcomeOf(evaluationCase: EvaluationCase, gateway: ModelGateway): Promise<CaseOutcome> {
  try {
    const caseDeck = deckOfCase(evaluationCase);
    if (caseDeck.status === 'refused') {
      return { status: 'could_not_run', code: caseDeck.code, message: printableSentence(caseDeck.message) };
    }
    const { deck } = caseDeck;
    const settings = defaultPlanSettings(deck);
    const plan = await planDeck(deck, gateway, settings);
    const target = await durationTarget(deck, settings);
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
