import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { NarrationFactCheckSchema } from './fact-check.ts';
import type { NarrationFactCheck } from './fact-check.ts';
import { FactCheckReportSchema } from './video-plan.ts';
import type { FactCheckReport } from './video-plan.ts';

const REFERENCE_DIR = new URL('../../../apps/orchestrator/fixtures/reference/', import.meta.url);

async function recordedReports(fileName: string): Promise<unknown[]> {
  const entries = JSON.parse(await readFile(new URL(fileName, REFERENCE_DIR), 'utf8')) as { report: unknown }[];
  return entries.map((entry) => entry.report);
}

const sampleReport: NarrationFactCheck = {
  passed: false,
  unsupported_claims: [{ scene_id: 's', claim: 'The moon is cheese.', reason: 'r' }],
  questions: [{ question: 'q', expected: '1', answered: '', correct: false, span_id: 'e:1', scene_id: 's' }],
};

for (const fileName of ['fact-check-runs.json', 'fact-check-cases.json']) {
  test(`reads every report the reference wrote in ${fileName}, unchanged, as does the loose schema`, async () => {
    const reports = await recordedReports(fileName);
    assert.ok(reports.length >= 12);
    for (const report of reports) {
      assert.deepStrictEqual(NarrationFactCheckSchema.parse(report), report);
      assert.deepStrictEqual(FactCheckReportSchema.parse(report), report);
    }
  });
}

test('names each field: a report with one missing or of another type is refused', () => {
  for (const field of ['scene_id', 'claim', 'reason'] as const) {
    const claim: Record<string, unknown> = { ...sampleReport.unsupported_claims[0] };
    delete claim[field];
    assert.equal(NarrationFactCheckSchema.safeParse({ ...sampleReport, unsupported_claims: [claim] }).success, false, field);
  }
  for (const field of ['question', 'expected', 'answered', 'correct', 'span_id', 'scene_id'] as const) {
    const question = { ...sampleReport.questions[0], [field]: 5 };
    assert.equal(NarrationFactCheckSchema.safeParse({ ...sampleReport, questions: [question] }).success, false, field);
  }
});

test('a report of this shape can be stored in a plan as it is', () => {
  // The assignment is the check: it stops compiling if the two types drift apart.
  const stored: FactCheckReport = sampleReport;
  assert.deepStrictEqual(FactCheckReportSchema.parse(stored), sampleReport);
});
