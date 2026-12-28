// The results of one evaluation run: the file that is written, and the lines that are printed.
// Neither holds a score. A rate over ten cases would look more certain than it is, and for the
// free stand-in it would mean nothing at all.
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import {
  CHART_ONELINER_PROMPT_ID,
  CHART_ONELINER_PROMPT_VERSION,
  TABLE_SUMMARY_PROMPT_ID,
  TABLE_SUMMARY_PROMPT_VERSION,
} from '../director/annotate.ts';
import { NARRATION_PROMPT_ID, NARRATION_PROMPT_VERSION } from '../director/narrate.ts';
import { OUTLINE_PROMPT_ID, OUTLINE_PROMPT_VERSION } from '../director/outline.ts';
import { DEFAULT_STAGE_MODELS } from '../director/plan-settings.ts';
import type { ModelGateway } from '../gateway/model-gateway.ts';
import type { ModelCallRecord } from '../gateway/usage-ledger.ts';
import { CHECKER_VERSION } from './checks.ts';
import type { Dataset } from './load-dataset.ts';
import type { CaseRun } from './run-dataset.ts';

export const RESULTS_FORMAT = 'briefrender-evaluation-results/1';

export const STAND_IN_NOTE =
  'The stand-in checks the machinery, not quality. It only reads the slides out, so whether a content check passes or fails here says nothing about a model.';

const PROMPT_VERSIONS: Readonly<Record<string, string>> = {
  [CHART_ONELINER_PROMPT_ID]: CHART_ONELINER_PROMPT_VERSION,
  [TABLE_SUMMARY_PROMPT_ID]: TABLE_SUMMARY_PROMPT_VERSION,
  [OUTLINE_PROMPT_ID]: OUTLINE_PROMPT_VERSION,
  [NARRATION_PROMPT_ID]: NARRATION_PROMPT_VERSION,
};

function sum(numbers: number[]): number {
  return numbers.reduce((total, value) => total + value, 0);
}

// As in the plan command's cost table, a reply from a cache used no tokens in this run.
function usageJson(records: ModelCallRecord[]) {
  const calls = records.filter((record) => !record.fromCache);
  return {
    requests: calls.length,
    replies_from_cache: records.length - calls.length,
    input_tokens: sum(calls.map((call) => call.usage.inputTokens)),
    output_tokens: sum(calls.map((call) => call.usage.outputTokens)),
    cache_read_tokens: sum(calls.map((call) => call.usage.cacheReadTokens)),
    cache_write_tokens: sum(calls.map((call) => call.usage.cacheWriteTokens)),
    cost_usd: sum(calls.map((call) => call.costUsd)),
    // Failed requests that may have been billed; their cost is missing from cost_usd.
    requests_of_unknown_cost: calls.filter((call) => !call.usageKnown).length,
  };
}

function caseJson(run: CaseRun) {
  const { evaluationCase, outcome, calls } = run;
  const { id, version, difficulty, purpose, expected } = evaluationCase;
  const common = {
    case_id: id,
    case_version: version,
    difficulty,
    purpose,
    status: outcome.status,
    // Why a person has to read the narration even when no check failed, or null.
    needs_human_reader: expected.needs_human_reader ?? null,
  };
  if (outcome.status === 'could_not_run') {
    const problem = { code: outcome.code, message: outcome.message };
    return { ...common, problem, checks: [], duration: null, narrations: null, usage: usageJson(calls) };
  }
  const { plan, target, checks } = outcome;
  return {
    ...common,
    problem: null,
    checks,
    duration: { seconds: plan.total_duration, shortest: target.shortestSeconds, longest: target.longestSeconds },
    // The words themselves, because a person has to read them; the checks cannot.
    narrations: plan.scenes.map(({ id, narration }) => ({ scene_id: id, text: narration.text, evidence_refs: narration.evidence_refs })),
    usage: usageJson(calls),
  };
}

export function resultsJson(dataset: Dataset, gatewayName: ModelGateway['name'], runs: CaseRun[], startedAt: Date) {
  const isStandIn = gatewayName === 'free-stand-in';
  const { annotate, outline, narration } = DEFAULT_STAGE_MODELS;
  return {
    format: RESULTS_FORMAT,
    dataset: { id: dataset.manifest.id, version: dataset.manifest.version },
    checker_version: CHECKER_VERSION,
    started_at: startedAt.toISOString(),
    gateway: gatewayName,
    // The models that the requests named. The stand-in answers in their place.
    models: { annotate: annotate.model, outline: outline.model, narration: narration.model },
    models_called: !isStandIn,
    prompt_versions: PROMPT_VERSIONS,
    note: isStandIn ? STAND_IN_NOTE : null,
    cases: runs.map(caseJson),
    totals: { cases: caseCounts(runs), usage: usageJson(runs.flatMap((run) => run.calls)) },
  };
}

function caseCounts(runs: CaseRun[]) {
  const checkedRuns = runs.filter((run) => run.outcome.status === 'checked');
  const forHumans = checkedRuns.filter((run) => run.evaluationCase.expected.needs_human_reader !== undefined);
  return {
    listed: runs.length,
    checked: checkedRuns.length,
    could_not_run: runs.length - checkedRuns.length,
    needs_human_reader: forHumans.length,
  };
}

// ── Printing ─────────────────────────────────────────────────────────────────

// Printed safely, because a note of the planner can hold ids that a model made up.
function caseLines({ evaluationCase, outcome }: CaseRun): string[] {
  if (outcome.status === 'could_not_run') {
    return [`${evaluationCase.id}: could not run (${outcome.code}): ${outcome.message}`];
  }
  const { plan, checks } = outcome;
  const failed = checks.filter((check) => check.outcome === 'failed');
  const reasonForHuman = evaluationCase.expected.needs_human_reader;
  return [
    `${evaluationCase.id}: ${plan.scenes.length} scenes, ${plan.total_duration.toFixed(1)} s; ${verdict(failed.length, reasonForHuman !== undefined)}`,
    ...failed.map(({ check, problems }) => `  ${check}: ${problems.map(printableSentence).join('; ')}`),
    ...(reasonForHuman === undefined ? [] : [`  needs a human reader: ${printableSentence(reasonForHuman)}`]),
  ];
}

function verdict(failedCount: number, needsHumanReader: boolean): string {
  if (failedCount > 0) {
    return 'these checks failed:';
  }
  return needsHumanReader ? 'no check failed, but that is not a pass:' : 'no check failed';
}

export function resultLines(gatewayName: ModelGateway['name'], runs: CaseRun[]): string[] {
  const { listed, checked, could_not_run, needs_human_reader } = caseCounts(runs);
  const humanNote = needs_human_reader === 0 ? '' : ` ${needs_human_reader} need(s) a human reader, whatever the checks say.`;
  return [
    ...(gatewayName === 'free-stand-in' ? [STAND_IN_NOTE] : []),
    ...runs.flatMap(caseLines),
    `${listed} cases: ${checked} checked, ${could_not_run} could not run.${humanNote}`,
  ];
}
