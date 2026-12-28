// What Langfuse is told about how an attempt went: names, yes or no, and numbers. Never the reason
// for a mark, a comment, a correction or a failure's message, because they can quote a source.
//
// Langfuse averages the scores that share a name. So the name says who judged: code, an AI judge
// and each person never end up in one average, and neither do a rehearsal and a real run.
import type { CreateScoreRequest } from '@langfuse/core';
import type { Ask } from '../run-record.ts';
import { attemptKey, stableId } from './run-results.ts';
import type { Outcome, PersonMark, RunCase, RunResults, TracedAttempt } from './run-results.ts';

type EvaluatorKind = RunResults['record']['exam']['evaluators'][number]['kind'];

// The environment that `plan` gives the trace, so that one filter finds both.
export const ENVIRONMENT = { rehearsal: 'stand-in', real: 'paid' } as const;

interface Subject {
  results: RunResults;
  runCase: RunCase;
  attempt: TracedAttempt;
}

type Outcomes = ReadonlyMap<string, Outcome>;

export function scoresOfAttempt(results: RunResults, runCase: RunCase, attempt: TracedAttempt): CreateScoreRequest[] {
  const subject = { results, runCase, attempt };
  const isFinished = attempt.status === 'finished';
  return [
    score(subject, 'BOOLEAN', ['summary', 'finished'], isFinished ? 1 : 0),
    // A crashed attempt has no marks: that nothing was decided says nothing about its evaluators.
    ...(isFinished ? automaticScores(subject) : []),
    ...personScores(subject),
    ...costScores(subject),
  ];
}

// No part can hold a space, so two different scores never get the same name.
function score({ results, runCase, attempt }: Subject, dataType: 'BOOLEAN' | 'NUMERIC', nameParts: string[], value: number, details: Record<string, unknown> = {}): CreateScoreRequest {
  const { run_id, experiment_id, variant, kind, finished_at, version_tested } = results.record;
  const name = [...(kind === 'rehearsal' ? ['rehearsal'] : []), ...nameParts].join(' / ');
  return {
    id: stableId(32, 'score', run_id, attempt.case_id, attempt.attempt, name),
    traceId: attempt.trace_id,
    name,
    value,
    dataType,
    environment: ENVIRONMENT[kind],
    // Langfuse replaces a score only when id, name and day are the same. So this is the day of the
    // run also for a review that was written later.
    timestamp: finished_at,
    metadata: { run_id, experiment_id, variant, kind, commit: version_tested.commit, case_id: attempt.case_id, case_version: runCase.version, case_approved: runCase.approved, attempt: attempt.attempt, ...details },
  };
}

function markScore(subject: Subject, source: string[], ask: Ask, outcome: Outcome, details: Record<string, unknown>): CreateScoreRequest {
  const { id, dimension, capability, critical } = ask;
  return score(subject, 'BOOLEAN', [...source, id], outcome === 'met' ? 1 : 0, { ...details, claim_id: id, dimension, capability, critical });
}

// A share or a number of failures says little without how much was decided, so the counts are always
// beside it. Without any decision it is left out: no failures would look like a safe version.
function summaryScores(subject: Subject, source: string[], outcomes: Outcomes, details: Record<string, unknown> = {}): CreateScoreRequest[] {
  const { asks } = subject.runCase;
  const decided = asks.filter((ask) => outcomes.has(ask.id));
  const met = decided.filter((ask) => outcomes.get(ask.id) === 'met');
  const critical = asks.filter((ask) => ask.critical);
  const criticalDecided = decided.filter((ask) => ask.critical);
  const criticalFailures = criticalDecided.filter((ask) => outcomes.get(ask.id) === 'not_met');
  const counts = { decided: decided.length, not_decided: asks.length - decided.length };
  const criticalCounts = { critical_decided: criticalDecided.length, critical_not_decided: critical.length - criticalDecided.length };
  const summaryScore = (name: string, value: number, basis: Record<string, number> = {}) => score(subject, 'NUMERIC', ['summary', ...source, name], value, { ...details, ...basis });
  return [
    ...Object.entries({ ...counts, ...criticalCounts }).map(([name, value]) => summaryScore(name, value)),
    ...(criticalDecided.length === 0 ? [] : [summaryScore('critical_failures', criticalFailures.length, criticalCounts)]),
    ...(decided.length === 0 ? [] : [summaryScore('share_met', met.length / decided.length, counts)]),
  ];
}

function automaticScores(subject: Subject): CreateScoreRequest[] {
  const { evaluators } = subject.results.record.exam;
  const outcomesByKind = new Map<EvaluatorKind, Map<string, Outcome>>(evaluators.map((evaluator) => [evaluator.kind, new Map()]));
  const marks = subject.attempt.marks.flatMap((mark) => {
    const ask = subject.runCase.asks.find((item) => item.id === mark.id);
    const evaluator = evaluators.find((item) => item.name === mark.evaluator);
    if (ask === undefined || evaluator === undefined) {
      return [];
    }
    const details = { evaluator: evaluator.name, evaluator_version: evaluator.version, evaluator_kind: evaluator.kind };
    if (mark.outcome === 'undecided') {
      return mark.opinion === null ? [] : [markScore(subject, ['opinion', evaluator.name], ask, mark.opinion, { ...details, is_opinion: true })];
    }
    outcomesByKind.get(evaluator.kind)?.set(mark.id, mark.outcome);
    return [markScore(subject, [evaluator.kind, evaluator.name], ask, mark.outcome, { ...details, is_opinion: false })];
  });
  return [...marks, ...[...outcomesByKind].flatMap(([kind, outcomes]) => summaryScores(subject, [kind], outcomes))];
}

function personScores(subject: Subject): CreateScoreRequest[] {
  const people = subject.results.peopleByAttempt.get(attemptKey(subject.attempt)) ?? new Map<string, Map<string, PersonMark>>();
  return [...people].flatMap(([reviewer, personMarks]) => {
    const name = reviewerName(reviewer);
    const marks = subject.runCase.asks.flatMap((ask) => {
      const mark = personMarks.get(ask.id);
      return mark === undefined ? [] : [markScore(subject, ['person', name], ask, mark.outcome, { evaluator: name, evaluator_kind: 'person', is_opinion: false, was_blind: mark.wasBlind })];
    });
    const outcomes = new Map([...personMarks].map(([claimId, mark]) => [claimId, mark.outcome]));
    const wasAllBlind = [...personMarks.values()].every((mark) => mark.wasBlind);
    return [...marks, ...summaryScores(subject, ['person', name], outcomes, { was_blind: wasAllBlind })];
  });
}

// Never added up: an estimate and a bill are not the same thing.
function costScores(subject: Subject): CreateScoreRequest[] {
  const { model_estimated_usd, model_at_most_usd, model_paid_usd } = subject.attempt.costs;
  const costs = Object.entries({ model_estimated_usd, model_at_most_usd, model_paid_usd });
  return costs.flatMap(([name, usd]) => (usd === null ? [] : [score(subject, 'NUMERIC', ['cost', name], usd)]));
}

// The file allows any text here. What had to be changed gets a piece of its hash, so that two
// reviewers never become one.
function reviewerName(reviewer: string): string {
  const safe = reviewer.replace(/[^A-Za-z0-9_.-]/g, '_');
  return safe === reviewer ? reviewer : `${safe}-${stableId(16, 'reviewer', reviewer).slice(0, 8)}`;
}
