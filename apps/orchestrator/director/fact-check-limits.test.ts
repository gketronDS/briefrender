import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { MAX_SCENES } from '../../../packages/render/src/render-issues.ts';
import { closestEvidence, evidenceById } from './fact-check-claims.ts';
import {
  findLimitIssue, findReportIssue, MAX_CHECKED_SCENES, MAX_EVIDENCE_CHARACTERS, MAX_EVIDENCE_SPANS, MAX_EVIDENCE_TEXT_CHARACTERS,
  MAX_HEADER_CHARACTERS, MAX_NARRATION_CHARACTERS,
} from './fact-check-limits.ts';
import { checkPlan } from './fact-check.ts';

interface PlanParts {
  narrations: string[];
  evidence: string[];
  kind?: string;
  locator?: Record<string, unknown>;
  table?: string[][];
}

// Every scene features the one element that holds all the evidence, and cites nothing.
function planOf({ narrations, evidence, kind = 'text', locator = {}, table }: PlanParts): VideoPlan {
  const spans = evidence.map((text, index) => ({ id: `v${index}`, kind, text, locator }));
  const element = { id: 'e', kind: 'x', bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: 'h', table, evidence: spans };
  const scenes = narrations.map((text, index) => ({
    id: `s${index}`, source_unit_id: 'u', element_ids: ['e'], narration: { text }, duration: 1,
  }));
  return parseVideoPlan({ id: 'p', job_id: 'j', deck_id: 'd', total_duration: 1, scenes, elements: { e: element } });
}

// Time this process has worked, which other programs on a busy machine do not change.
function processorSeconds(): number {
  return process.cpuUsage().user / 1_000_000;
}

function numberedWords(first: number, count: number): string {
  return Array.from({ length: count }, (_, index) => `w${(first + index) % 9973}`).join(' ');
}

test('checks as many scenes as render accepts', () => {
  assert.equal(MAX_CHECKED_SCENES, MAX_SCENES);
});

test('accepts a plan at each limit and refuses it one past', () => {
  const sceneNarrations = (count: number) => Array.from({ length: count }, () => 'Hi.');
  assert.equal(findLimitIssue(planOf({ narrations: sceneNarrations(60), evidence: [] })), null);
  assert.equal(findLimitIssue(planOf({ narrations: sceneNarrations(61), evidence: [] }))?.code, 'too_many_scenes');

  assert.equal(findLimitIssue(planOf({ narrations: ['x'.repeat(MAX_NARRATION_CHARACTERS)], evidence: [] })), null);
  const tooLong = findLimitIssue(planOf({ narrations: ['Hi.', 'x'.repeat(MAX_NARRATION_CHARACTERS + 1)], evidence: [] }));
  assert.deepStrictEqual(tooLong, {
    code: 'narration_too_long', message: 'The narration of scene number 2 is longer than 10000 characters; shorten it.',
  });

  assert.equal(findLimitIssue(planOf({ narrations: ['Hi.'], evidence: Array(MAX_EVIDENCE_SPANS).fill('x') })), null);
  assert.equal(findLimitIssue(planOf({ narrations: ['Hi.'], evidence: Array(MAX_EVIDENCE_SPANS + 1).fill('x') }))?.code, 'too_much_evidence');
  assert.equal(findLimitIssue(planOf({ narrations: ['Hi.'], evidence: Array(MAX_EVIDENCE_CHARACTERS / 1000).fill('x'.repeat(1000)) })), null);
  assert.equal(findLimitIssue(planOf({ narrations: ['Hi.'], evidence: Array(MAX_EVIDENCE_CHARACTERS / 1000 + 1).fill('x'.repeat(1000)) }))?.code, 'too_much_evidence');
});

test('limits one piece of evidence and one table header, in the first row or the first column', () => {
  const evidenceOf = (length: number) => findLimitIssue(planOf({ narrations: ['Hi.'], evidence: ['x'.repeat(length)] }));
  assert.equal(evidenceOf(MAX_EVIDENCE_TEXT_CHARACTERS), null);
  assert.equal(evidenceOf(MAX_EVIDENCE_TEXT_CHARACTERS + 1)?.code, 'evidence_too_long');

  const longest = ' '.repeat(MAX_HEADER_CHARACTERS);
  const tooLong = `${longest} `;
  const tableOf = (table: string[][]) => findLimitIssue(planOf({ narrations: ['Hi.'], evidence: [], table }));
  assert.equal(tableOf([['', longest], [longest, tooLong]]), null);
  assert.equal(tableOf([['', tooLong], ['', '']])?.code, 'table_header_too_long');
  assert.equal(tableOf([['', ''], [tooLong, '']])?.code, 'table_header_too_long');
});

// Both inputs come from a review: the first took 47 s for one scene, the second 148 s.
test('ends quickly on repeated letters and on blank table headers of any length', () => {
  const started = processorSeconds();
  for (const evidenceLength of [MAX_EVIDENCE_TEXT_CHARACTERS, 2_000_000]) {
    const pieces = MAX_EVIDENCE_CHARACTERS / evidenceLength;
    const narration = `a a b${'a'.repeat(9_990)}`;
    refuseOrCheck(planOf({ narrations: Array(60).fill(narration), evidence: Array(pieces).fill('a'.repeat(evidenceLength)) }));
  }
  for (const headerLength of [MAX_HEADER_CHARACTERS, 1_000_000]) {
    const parts = { narrations: ['Hi.'], evidence: Array(20_000).fill('1'), kind: 'table_cell', locator: { row: 0, col: 0 } };
    refuseOrCheck(planOf({ ...parts, table: [[' '.repeat(headerLength)]] }));
  }
  const seconds = processorSeconds() - started;
  assert.ok(seconds < 10, `${seconds} s`);
});

function refuseOrCheck(plan: VideoPlan): void {
  if (findLimitIssue(plan) === null) {
    checkPlan(plan);
  }
}

test('refuses more comparisons than fit in a few seconds', () => {
  const shortClaims = 'a b c. '.repeat(1400);
  const plan = planOf({ narrations: Array(60).fill(shortClaims), evidence: Array.from({ length: 5000 }, (_, index) => `evidence ${index}`) });
  assert.equal(findLimitIssue(plan)?.code, 'too_much_to_compare');
});

test('refuses a report that long table headers blow up', () => {
  const cells = Array<string>(1000).fill('1');
  const parts = { narrations: ['Hi.'], evidence: cells, kind: 'table_cell', locator: { row: 0 } };
  const small = checkPlan(planOf({ ...parts, table: [['Revenue']] }));
  const large = checkPlan(planOf({ ...parts, table: [['x'.repeat(10_000)]] }));
  assert.equal(findReportIssue(small), null);
  assert.equal(findReportIssue(large)?.code, 'report_too_large');
});

test('checks 60 scenes of the longest narration in well under a second each', () => {
  const sentences = (scene: number) => Array.from({ length: 200 }, (_, index) => `${numberedWords(scene * 977 + index * 31, 15)}.`).join(' ');
  const narrations = Array.from({ length: 60 }, (_, scene) => sentences(scene).slice(0, MAX_NARRATION_CHARACTERS));
  // Each piece of evidence shares words with some claims, never enough to support one.
  const plan = planOf({ narrations, evidence: Array.from({ length: 1000 }, (_, index) => `${numberedWords(index * 5, 6)} end`) });
  const started = processorSeconds();
  assert.equal(findLimitIssue(plan), null);
  const report = checkPlan(plan);
  const seconds = processorSeconds() - started;
  assert.ok(report.unsupported_claims.length > 1000);
  assert.ok(seconds < 30, `${seconds} s for 60 scenes`);
});

test('shows the evidence that shares the most words with a claim', () => {
  const plan = planOf({ narrations: ['Hi.'], evidence: ['Costs fell', 'Nothing here', 'Revenue fell last year', 'Revenue'] });
  const search = closestEvidence('Revenue fell, and fell again.', evidenceById(plan), 2);
  assert.equal(search.claimWords, 4);
  assert.deepStrictEqual(search.closest.map(({ span, sharedWords }) => [span.id, sharedWords]), [['v2', 2], ['v0', 1]]);
});
