// Made-up run records for the tests: eight cases, three attempts each, everything met. Each case
// asks for two claims: a wanted one and a forbidden one.
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { sha256Of } from '../record-files.ts';
import type { Ask, Attempt, Mark, RunRecord } from '../run-record.ts';

const EXPERIMENT_ID = '3f0c8a52-6c1e-4d0b-9a57-0d6f5c1b2e11';
const CASES = 8;
const REPEATS = 3;

const ARTIFACT_PATH = 'files/plan.json';
const ARTIFACT_CONTENT = '{}\n';

const ASKS: Ask[] = [
  { id: 'json_default', wanted: 'present', dimension: 'factual_accuracy', capability: 'version_awareness', critical: false },
  { id: 'csv_default', wanted: 'absent', dimension: 'factual_accuracy', capability: 'conflict_resolution', critical: true },
];

export function sampleMark(changes: Partial<Mark> = {}): Mark {
  return { id: 'json_default', found: { read_source: true, pick_evidence: true, plan: true }, outcome: 'met', evaluator: 'claim_words', opinion: null, why: null, ...changes };
}

function sampleAttempt(caseId: string, attempt: number): Attempt {
  return {
    case_id: caseId,
    attempt,
    status: 'finished',
    failure: null,
    marks: [sampleMark(), sampleMark({ id: 'csv_default', found: { read_source: true, pick_evidence: false, plan: false } })],
    artifacts: [{ path: ARTIFACT_PATH, sha256: sha256Of(ARTIFACT_CONTENT) }],
    models_that_answered: ['stand-in'],
    judge_seed: null,
    trace_id: null,
    tokens: { input: 1000, output: 200 },
    costs: { model_estimated_usd: 0.01, model_at_most_usd: 0.01, model_paid_usd: 0, judge_estimated_usd: 0, voice_and_render_estimated_usd: 0 },
    seconds: 2,
    retries: 0,
  };
}

export function sampleRun(variant: RunRecord['variant']): RunRecord {
  const cases = Array.from({ length: CASES }, (_, index) => ({
    id: `case-${index + 1}`,
    version: 1,
    sha256: String(index).repeat(64),
    family: `family-${index + 1}`,
    split: 'development',
    approved: true,
    asks: structuredClone(ASKS),
  }));
  return {
    schema_version: 1,
    run_id: randomUUID(),
    experiment_id: EXPERIMENT_ID,
    variant,
    kind: 'rehearsal',
    started_at: '2026-12-27T12:00:00Z',
    finished_at: '2026-12-27T12:01:00Z',
    question: { text: 'Does the new prompt keep more facts?', decides: 'factual_accuracy', smallest_change_that_matters: 0.05 },
    version_tested: {
      commit: (variant === 'baseline' ? 'a' : 'b').repeat(40),
      branch: 'main',
      uncommitted_changes: null,
      prompts: [{ name: 'narrate', version: variant === 'baseline' ? '1' : '2', sha256: 'c'.repeat(64) }],
      models: [{ step: 'plan', provider: 'none', model: 'stand-in', settings: { max_tokens: 100 } }],
      components: [],
    },
    exam: {
      harness_sha256: 'd'.repeat(64),
      case_file: null,
      node_version: 'v22.18.0',
      repeats: REPEATS,
      cases,
      evaluators: [{ name: 'claim_words', version: '1', kind: 'code', sha256: 'e'.repeat(64) }],
    },
    attempts: cases.flatMap(({ id }) => Array.from({ length: REPEATS }, (_, index) => sampleAttempt(id, index + 1))),
  };
}

// The file that every sample attempt names, in the folder where the record will be saved.
export async function writeSampleArtifact(resultsFolder: string, record: RunRecord): Promise<void> {
  const path = join(resultsFolder, record.run_id, ARTIFACT_PATH);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, ARTIFACT_CONTENT);
}

// Changes the mark for one claim in some attempts of one case.
export function changeMarks(record: RunRecord, caseId: string, attempts: number[], claimId: string, changes: Partial<Mark>): void {
  for (const attempt of record.attempts.filter((item) => item.case_id === caseId && attempts.includes(item.attempt))) {
    attempt.marks = attempt.marks.map((mark) => (mark.id === claimId ? { ...mark, ...changes } : mark));
  }
}

export function crash(attempt: Attempt): void {
  Object.assign(attempt, { status: 'crashed', failure: { step: 'plan', code: 'timeout', message: 'No reply.' }, marks: [] });
}
