// Made-up run records for the tests: eight cases, three attempts each, everything met.
import { randomUUID } from 'node:crypto';
import type { Attempt, Mark, RunRecord } from '../run-record.ts';

const EXPERIMENT_ID = '3f0c8a52-6c1e-4d0b-9a57-0d6f5c1b2e11';
const CASES = 8;
const REPEATS = 3;

export function sampleMark(changes: Partial<Mark> = {}): Mark {
  return {
    id: 'json_default',
    wanted: 'present',
    dimension: 'factual_accuracy',
    capability: 'version_awareness',
    critical: false,
    found: { read_source: true, pick_evidence: true, plan: true },
    outcome: 'met',
    evaluator: 'claim_words',
    why: null,
    ...changes,
  };
}

function sampleAttempt(caseId: string, attempt: number): Attempt {
  return {
    case_id: caseId,
    attempt,
    status: 'finished',
    failure: null,
    marks: [sampleMark()],
    artifacts: [],
    trace_id: null,
    tokens: { input: 1000, output: 200 },
    costs: { model_estimated_usd: 0.01, model_paid_usd: 0, judge_estimated_usd: 0, voice_and_render_estimated_usd: 0 },
    seconds: 2,
    retries: 0,
  };
}

export function sampleRun(variant: RunRecord['variant']): RunRecord {
  const cases = Array.from({ length: CASES }, (_, index) => ({ id: `case-${index + 1}`, version: 1, sha256: String(index).repeat(64), family: `family-${index + 1}` }));
  return {
    schema_version: 1,
    run_id: randomUUID(),
    experiment_id: EXPERIMENT_ID,
    variant,
    kind: 'rehearsal',
    started_at: '2026-12-27T12:00:00Z',
    question: { text: 'Does the new prompt keep more facts?', decides: 'factual_accuracy', smallest_change_that_matters: 0.05 },
    version_tested: {
      commit: (variant === 'baseline' ? 'a' : 'b').repeat(40),
      branch: 'main',
      has_uncommitted_changes: false,
      prompts: [{ name: 'narrate', version: '1', sha256: 'c'.repeat(64) }],
      models: [{ step: 'plan', provider: 'none', model: 'stand-in', settings: { max_tokens: 100 } }],
    },
    exam: {
      harness_commit: 'd'.repeat(40),
      repeats: REPEATS,
      cases,
      evaluators: [{ name: 'claim_words', version: '1', kind: 'code', sha256: 'e'.repeat(64) }],
    },
    attempts: cases.flatMap(({ id }) => Array.from({ length: REPEATS }, (_, index) => sampleAttempt(id, index + 1))),
  };
}

// Changes the only mark of some attempts of one case.
export function changeMarks(record: RunRecord, caseId: string, attempts: number[], changes: Partial<Mark>): void {
  for (const attempt of record.attempts) {
    if (attempt.case_id === caseId && attempts.includes(attempt.attempt)) {
      attempt.marks = [sampleMark(changes)];
    }
  }
}
