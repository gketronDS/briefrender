// The `check` command: compares the narration in plan.json with the evidence the plan holds,
// writes the result into plan.json's `fact_check`, and prints a short report. No model is
// asked and nothing is sent anywhere. docs/fact-check.md explains the result.
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { EvidenceSpan } from '../../../packages/contracts/src/deck.ts';
import type { NarrationFactCheck, UnsupportedClaim } from '../../../packages/contracts/src/fact-check.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { claimsToAudit, closestEvidence, evidenceById } from '../../orchestrator/director/fact-check-claims.ts';
import { findLimitIssue, findReportIssue } from '../../orchestrator/director/fact-check-limits.ts';
import type { FactCheckLimitCode } from '../../orchestrator/director/fact-check-limits.ts';
import { ANSWERED_RATE_TO_PASS, checkPlan } from '../../orchestrator/director/fact-check.ts';
import { readInputFile, replaceJsonFile, safeText } from './check-files.ts';
import type { InputFileCode } from './check-files.ts';
import type { CliIo } from './cli.ts';
import { fileSystemError, planJsonPath } from './plan-files.ts';

export const CHECK_USAGE_LINE = 'Usage: npm run cli -- check <folder> [--strict]';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// A longer list is in plan.json; the terminal shows the first ones.
const MAX_CLAIMS_SHOWN = 20;
const CLOSEST_EVIDENCE_SHOWN = 3;

export interface CheckArguments {
  folder: string;
  strict: boolean;
}

export type CheckIssueCode = InputFileCode | FactCheckLimitCode | 'deck_mismatch' | 'plan_unwritable';

export interface CheckIssue {
  code: CheckIssueCode;
  message: string;
}

interface CheckedPlan {
  plan: VideoPlan;
  report: NarrationFactCheck;
}

// argv is what follows 'check'. A blank folder or an unknown option is bad usage (null).
export function parseCheckArguments(argv: string[]): CheckArguments | null {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { strict: { type: 'boolean' } } });
  } catch {
    return null;
  }
  const folder = parsed.positionals[0];
  if (parsed.positionals.length !== 1 || folder === undefined || folder.trim() === '') {
    return null;
  }
  return { folder, strict: parsed.values.strict === true };
}

export async function runCheckCommand(argv: string[], io: CliIo): Promise<number> {
  const args = parseCheckArguments(argv);
  if (args === null) {
    io.stderr.write(`${CHECK_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }

  const checked = await checkFolder(args.folder);
  if ('issue' in checked) {
    io.stderr.write(`${checked.issue.message}\n`);
    return EXIT_FAILED;
  }

  const { plan, report } = checked;
  const lines = [...sceneTable(plan, report), ...claimLines(plan, report.unsupported_claims), ...resultLines(report)];
  for (const line of lines) {
    io.stdout.write(`${line}\n`);
  }
  io.stdout.write(`Wrote ${planJsonPath(args.folder)}\n`);

  // Today a report with an unsupported claim never passes, so --strict adds nothing yet. It
  // states the caller's demand, and keeps it if the pass rule is ever relaxed.
  const strictFailure = args.strict && report.unsupported_claims.length > 0;
  return report.passed && !strictFailure ? EXIT_OK : EXIT_FAILED;
}

// Reads both files, checks the plan and writes the report into plan.json. A refused input
// leaves plan.json as it was. Exported so that a test can read the refusal's code.
export async function checkFolder(folder: string): Promise<CheckedPlan | { issue: CheckIssue }> {
  const deckRead = await readInputFile(join(folder, 'deck.json'), 'deck', 'a deck', parseDeck, { willBeWrittenBack: false });
  if ('issue' in deckRead) {
    return deckRead;
  }
  const planPath = planJsonPath(folder);
  const planRead = await readInputFile(planPath, 'plan', 'a video plan', parseVideoPlan, { willBeWrittenBack: true });
  if ('issue' in planRead) {
    return planRead;
  }
  const deck = deckRead.value;
  const plan = planRead.value;

  if (plan.deck_id !== deck.id) {
    const message =
      `plan.json was made from deck "${safeText(plan.deck_id)}", but deck.json is deck "${safeText(deck.id)}"; ` +
      'run the plan step again on this folder.';
    return { issue: { code: 'deck_mismatch', message } };
  }
  const limitIssue = findLimitIssue(plan);
  if (limitIssue !== null) {
    return { issue: limitIssue };
  }

  const report = checkPlan(plan);
  const reportIssue = findReportIssue(report);
  if (reportIssue !== null) {
    return { issue: reportIssue };
  }

  // The JSON read from the file is written back with only `fact_check` replaced: every other
  // key and value stays, unknown keys too, and no default is filled in. The text is written
  // anew, so spacing, the spelling of a number (5.0 becomes 5, digits past the 17th are
  // dropped) and the place of keys that are whole numbers can change, and of a key that
  // appears twice only the last value was read. `revision` counts edits to the plan and a check is not one: the reference
  // also saves a new report under the same revision.
  const planJson = { ...(planRead.raw as Record<string, unknown>), fact_check: report };
  try {
    await replaceJsonFile(planPath, planJson);
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return { issue: { code: 'plan_unwritable', message: `Cannot write output: ${planPath} (${fileError.code})` } };
  }
  return { plan, report };
}

function sceneTable(plan: VideoPlan, report: NarrationFactCheck): string[] {
  const evidence = evidenceById(plan);
  const rows = [['Scene', 'Claims checked', 'Unsupported', 'Facts stated']];
  for (const scene of plan.scenes) {
    const { citesEvidence, claims } = claimsToAudit(scene, evidence);
    const unsupported = report.unsupported_claims.filter((claim) => claim.scene_id === scene.id);
    const questions = report.questions.filter((question) => question.scene_id === scene.id);
    const stated = questions.filter((question) => question.correct);
    rows.push([
      safeText(scene.id),
      citesEvidence ? '0 (cites evidence)' : String(claims.length),
      String(unsupported.length),
      `${stated.length} of ${questions.length}`,
    ]);
  }
  return alignedRows(rows);
}

// Pads every column but the last to its widest cell.
function alignedRows(rows: string[][]): string[] {
  const columnCount = rows[0]?.length ?? 0;
  const widths = Array.from({ length: columnCount }, (_, column) => Math.max(...rows.map((row) => row[column]?.length ?? 0)));
  return rows.map((row) => row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join('  ').trimEnd());
}

function claimLines(plan: VideoPlan, claims: UnsupportedClaim[]): string[] {
  if (claims.length === 0) {
    return [];
  }
  const evidence = evidenceById(plan);
  const lines = ['', `Unsupported claims: ${claims.length}, each compared with all ${evidence.size} pieces of evidence in the plan`];
  for (const claim of claims.slice(0, MAX_CLAIMS_SHOWN)) {
    lines.push(`  ${safeText(claim.scene_id)}: "${safeText(claim.claim)}"`);
    lines.push(...closestEvidenceLines(claim.claim, evidence));
  }
  if (claims.length > MAX_CLAIMS_SHOWN) {
    lines.push(`  and ${claims.length - MAX_CLAIMS_SHOWN} more, listed in plan.json under fact_check`);
  }
  return lines;
}

function closestEvidenceLines(claim: string, evidence: ReadonlyMap<string, EvidenceSpan>): string[] {
  const { claimWords, closest } = closestEvidence(claim, evidence, CLOSEST_EVIDENCE_SHOWN);
  if (closest.length === 0) {
    return ['    no evidence shares a word with it'];
  }
  return closest.map(({ span, sharedWords }) => {
    return `    closest: ${safeText(span.id)} "${safeText(span.text)}" (${sharedWords} of ${claimWords} words)`;
  });
}

function resultLines(report: NarrationFactCheck): string[] {
  const questionCount = report.questions.length;
  const statedCount = report.questions.filter((question) => question.correct).length;
  const neededPercent = ANSWERED_RATE_TO_PASS * 100;
  const lines = [''];
  if (questionCount > 0) {
    // Rounded down, so that 69.9% is never shown as the 70% that would pass.
    const statedPercent = Math.floor((statedCount * 100) / questionCount);
    lines.push(`Facts stated by the narration: ${statedCount} of ${questionCount} (${statedPercent}%; ${neededPercent}% needed)`);
  }
  lines.push(`Fact check: ${report.passed ? 'passed' : 'not passed'}`);
  return lines;
}
