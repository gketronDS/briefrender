// The `check` command: compares the narration in plan.json with the evidence the plan holds,
// writes the result into plan.json's `fact_check`, and prints a short report. No model is
// asked. When the plan run was recorded, the counts of the check are added to its trace (see
// outcome-recording.ts). docs/fact-check.md explains the result.
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck, EvidenceSpan } from '../../../packages/contracts/src/deck.ts';
import type { CheckSummary, FactQuestion, NarrationFactCheck, StoredFactCheck, UnsupportedClaim } from '../../../packages/contracts/src/fact-check.ts';
import { LONG_TEXT, printableLine, quoted } from '../../../packages/contracts/src/printable-text.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { compareEvidenceWithDeck, findComparisonIssue } from '../../orchestrator/director/evidence-comparison.ts';
import { closestEvidence, evidenceById } from '../../orchestrator/director/fact-check-claims.ts';
import { findLimitIssue, findReportIssue } from '../../orchestrator/director/fact-check-limits.ts';
import type { FactCheckLimitCode } from '../../orchestrator/director/fact-check-limits.ts';
import { checkPlan } from '../../orchestrator/director/fact-check.ts';
import { findRereadProblem, readInputFile, replaceTextFile } from './check-files.ts';
import type { InputFileCode } from './check-files.ts';
import { canBeAnswered, checkedScenes, findScenesCitingOnlyCode, onlyCodeLines, resultLines, summarize } from './check-summary.ts';
import type { SceneCheck } from './check-summary.ts';
import type { CliIo } from './cli.ts';
import { decideOutcomeTracing, readDraftToRecord, recordCheck } from './outcome-recording.ts';
import type { OutcomeTracking } from './outcome-recording.ts';
import { fileSystemError, planJsonPath } from './plan-files.ts';
import { withPlanLock } from './plan-lock.ts';

export const CHECK_USAGE_LINE = 'Usage: npm run cli -- check <folder> [--strict]';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// A longer list is in plan.json; the terminal shows the first ones.
const MAX_ITEMS_SHOWN = 20;
const CLOSEST_EVIDENCE_SHOWN = 3;

export interface CheckArguments {
  folder: string;
  strict: boolean;
}

export type CheckIssueCode = InputFileCode | FactCheckLimitCode | 'deck_mismatch' | 'plan_changed' | 'plan_unwritable';

export interface CheckIssue {
  code: CheckIssueCode;
  message: string;
}

export interface CheckedPlan {
  plan: VideoPlan;
  report: NarrationFactCheck;
  scenes: SceneCheck[];
  summary: CheckSummary;
  // Scenes whose narration cites code from a brief and nothing else.
  scenesCitingOnlyCode: string[];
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

export interface CheckOptions {
  // Runs after the check is worked out and before plan.json is replaced. Tests use it to change
  // the file at that moment.
  beforeReplace?: () => Promise<void>;
  // Without it nothing is recorded.
  tracking?: OutcomeTracking;
}

export async function runCheckCommand(argv: string[], io: CliIo, options: CheckOptions = {}): Promise<number> {
  const args = parseCheckArguments(argv);
  if (args === null) {
    io.stderr.write(`${CHECK_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }

  // Held from the first read to the rename, so an edit made meanwhile cannot be overwritten, and
  // the draft that is read is the one this plan came from. Nothing is waited for before the lock.
  const locked = await withPlanLock(args.folder, async () => {
    const tracing = await decideOutcomeTracing(options.tracking);
    const checked = await checkFolder(args.folder, options);
    return { tracing, checked, draft: await readDraftToRecord(args.folder, tracing) };
  });
  if (!locked.ok) {
    io.stderr.write(`${locked.issue.message}\n`);
    return EXIT_FAILED;
  }
  const { tracing, checked, draft } = locked.value;
  if ('issue' in checked) {
    io.stderr.write(`${checked.issue.message}\n`);
    return EXIT_FAILED;
  }

  const { plan, report, scenes, summary, scenesCitingOnlyCode } = checked;
  const lines = [
    ...sceneTable(scenes),
    ...claimLines(plan, report.unsupported_claims),
    ...unstatedFactLines(report.questions),
    ...resultLines(scenes, summary),
    ...onlyCodeLines(scenesCitingOnlyCode),
  ];
  for (const line of lines) {
    io.stdout.write(`${line}\n`);
  }
  io.stdout.write(`Wrote ${planJsonPath(args.folder)}\n`);
  await recordCheck(io, tracing, draft, checked);

  // Today a report with an unsupported claim never passes, so --strict adds nothing yet. It
  // states the caller's demand, and keeps it if the pass rule is ever relaxed.
  const strictFailure = args.strict && report.unsupported_claims.length > 0;
  return summary.failures.length === 0 && !strictFailure ? EXIT_OK : EXIT_FAILED;
}

// Reads both files, checks the plan and writes the report into plan.json. A refused input
// leaves plan.json as it was. The caller holds the plan lock. Exported so that a test can read the
// refusal's code.
export async function checkFolder(folder: string, options: CheckOptions = {}): Promise<CheckedPlan | { issue: CheckIssue }> {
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

  const checked = await checkWithDeck(plan, deck);
  if ('issue' in checked) {
    return checked;
  }
  const { report, summary } = checked;
  const storedReport: StoredFactCheck = { ...report, summary };

  // The JSON read from the file is written back with only `fact_check` replaced: every other
  // key and value stays, unknown keys too, and no default is filled in. The text is written
  // anew, so spacing, the spelling of a number (5.0 becomes 5, digits past the 17th are
  // dropped) and the place of keys that are whole numbers can change, and of a key that
  // appears twice only the last value was read. `revision` counts edits to the plan and a check is not one: the reference
  // also saves a new report under the same revision.
  const planJson = { ...(planRead.raw as Record<string, unknown>), fact_check: storedReport };
  const newText = `${JSON.stringify(planJson, null, 2)}\n`;
  const rereadProblem = findRereadProblem(planJson, newText);
  if (rereadProblem !== null) {
    const message =
      `With the result of the check, plan.json could not be read again (${rereadProblem}), so nothing was written; ` +
      'split the deck into smaller decks.';
    return { issue: { code: 'report_too_large', message } };
  }

  await options.beforeReplace?.();
  try {
    const isReplaced = await replaceTextFile(planPath, planRead.bytes, newText);
    if (!isReplaced) {
      const message = `${planPath} was changed by another program during this check, so the result was not written; run check again.`;
      return { issue: { code: 'plan_changed', message } };
    }
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    if (fileError.code === 'ENOENT') {
      const message = `${planPath} was removed by another program during this check, so the result was not written.`;
      return { issue: { code: 'plan_changed', message } };
    }
    return { issue: { code: 'plan_unwritable', message: `Cannot write output: ${planPath} (${fileError.code})` } };
  }
  return checked;
}

// The check itself. It reads and writes no file, so the script editor page uses it too.
export async function checkWithDeck(plan: VideoPlan, deck: Deck): Promise<CheckedPlan | { issue: CheckIssue }> {
  if (plan.deck_id !== deck.id) {
    const message =
      `plan.json was made from deck ${quoted(plan.deck_id)}, but deck.json is deck ${quoted(deck.id)}; ` +
      'run the plan step again on this folder.';
    return { issue: { code: 'deck_mismatch', message } };
  }
  const limitIssue = findLimitIssue(plan) ?? findComparisonIssue(plan, deck);
  if (limitIssue !== null) {
    return { issue: limitIssue };
  }

  const report = checkPlan(plan);
  const reportIssue = findReportIssue(report);
  if (reportIssue !== null) {
    return { issue: reportIssue };
  }

  const scenes = checkedScenes(plan, report);
  const comparison = await compareEvidenceWithDeck(plan, deck);
  const summary = summarize(scenes, report, comparison);
  return { plan, report, scenes, summary, scenesCitingOnlyCode: findScenesCitingOnlyCode(plan, deck) };
}

function sceneTable(scenes: SceneCheck[]): string[] {
  const rows = [['Scene', 'Claims checked', 'Unsupported', 'Facts stated']];
  for (const scene of scenes) {
    const stated = scene.questions.filter((question) => question.correct);
    rows.push([
      printableLine(scene.sceneId),
      scene.citesEvidence ? '0 (cites evidence)' : String(scene.sentencesAudited),
      String(scene.unsupportedClaims),
      `${stated.length} of ${scene.questions.length}`,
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
  for (const claim of claims.slice(0, MAX_ITEMS_SHOWN)) {
    lines.push(`  ${printableLine(claim.scene_id)}: ${quoted(claim.claim, LONG_TEXT)}`);
    lines.push(...closestEvidenceLines(claim.claim, evidence));
  }
  lines.push(...moreLine(claims.length));
  return lines;
}

function moreLine(itemCount: number): string[] {
  const hiddenCount = itemCount - MAX_ITEMS_SHOWN;
  return hiddenCount > 0 ? [`  and ${hiddenCount} more, listed in plan.json under fact_check`] : [];
}

// In a scene that cites evidence, an unstated fact is the only trace of a wrong number, so
// these are shown even when the check passes.
function unstatedFactLines(questions: FactQuestion[]): string[] {
  const unstated = questions.filter((question) => !question.correct && canBeAnswered(question));
  const unanswerableCount = questions.filter((question) => !canBeAnswered(question)).length;
  const lines: string[] = [];
  if (unstated.length > 0) {
    lines.push('', `Facts not stated: ${unstated.length}`);
    for (const { scene_id: sceneId, question, expected } of unstated.slice(0, MAX_ITEMS_SHOWN)) {
      lines.push(`  ${printableLine(sceneId)}: ${quoted(question, LONG_TEXT)} expects ${quoted(expected, LONG_TEXT)}`);
    }
    lines.push(...moreLine(unstated.length));
  }
  if (unanswerableCount > 0) {
    const reason = 'because the table cell or label is empty or has only punctuation';
    lines.push('', `Facts that cannot be stated: ${unanswerableCount}, ${reason}. They count as not stated all the same.`);
  }
  return lines;
}

function closestEvidenceLines(claim: string, evidence: ReadonlyMap<string, EvidenceSpan>): string[] {
  const { claimWords, closest } = closestEvidence(claim, evidence, CLOSEST_EVIDENCE_SHOWN);
  if (closest.length === 0) {
    return ['    no evidence shares a word with it'];
  }
  return closest.map(({ span, sharedWords }) => {
    return `    closest: ${printableLine(span.id)} ${quoted(span.text, LONG_TEXT)} (${sharedWords} of ${claimWords} words)`;
  });
}
