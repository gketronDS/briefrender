// What the fact check refuses to work on, so that a mistaken or hostile plan cannot tie up
// the machine. Each refusal is one typed issue with one plain sentence, as in render-issues.ts.
import type { NarrationFactCheck } from '../../../packages/contracts/src/fact-check.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { claimsToAudit, evidenceById } from './fact-check-claims.ts';

// As many scenes as `render` accepts.
export const MAX_CHECKED_SCENES = 60;
// More than ten minutes of speech, which is longer than the longest video `render` makes.
export const MAX_NARRATION_CHARACTERS = 10_000;
export const MAX_EVIDENCE_SPANS = 20_000;
export const MAX_EVIDENCE_CHARACTERS = 2_000_000;
// One piece of evidence, or one cell of a table's first row or first column.
export const MAX_EVIDENCE_TEXT_CHARACTERS = 100_000;
export const MAX_HEADER_CHARACTERS = 10_000;
// Characters read when every claim is compared with every piece of evidence: for each pair,
// at most the sum of the two lengths (see containsText). Measured at about 2 nanoseconds of
// processor time each for ordinary text, and 12 for text made to be slow. So the longest
// check takes some 2 seconds, or 12 at worst. Every narration that fits in the longest
// video `render` makes is far below this.
export const MAX_COMPARED_CHARACTERS = 1_000_000_000;
// A question repeats table headers, so a long header in many cells could make a small plan
// produce a huge report.
export const MAX_QUESTION_CHARACTERS = 5_000_000;

export type FactCheckLimitCode =
  | 'too_many_scenes'
  | 'narration_too_long'
  | 'evidence_too_long'
  | 'table_header_too_long'
  | 'too_much_evidence'
  | 'too_much_to_compare'
  | 'too_much_deck_content'
  | 'report_too_large';

export interface FactCheckLimitIssue {
  code: FactCheckLimitCode;
  message: string;
}

// The first limit the plan is over, or null when it can be checked. Run it before checkPlan.
export function findLimitIssue(plan: VideoPlan): FactCheckLimitIssue | null {
  if (plan.scenes.length > MAX_CHECKED_SCENES) {
    const message = `The plan has ${plan.scenes.length} scenes; at most ${MAX_CHECKED_SCENES} can be checked. Split the deck into smaller decks.`;
    return { code: 'too_many_scenes', message };
  }

  const longSceneIndex = plan.scenes.findIndex((scene) => scene.narration.text.length > MAX_NARRATION_CHARACTERS);
  if (longSceneIndex !== -1) {
    const message = `The narration of scene number ${longSceneIndex + 1} is longer than ${MAX_NARRATION_CHARACTERS} characters; shorten it.`;
    return { code: 'narration_too_long', message };
  }

  const evidence = evidenceById(plan);
  const longSpan = [...evidence.values()].find((span) => span.text.length > MAX_EVIDENCE_TEXT_CHARACTERS);
  if (longSpan !== undefined) {
    const message = `One piece of evidence in the plan is longer than ${MAX_EVIDENCE_TEXT_CHARACTERS} characters; split that text in the deck.`;
    return { code: 'evidence_too_long', message };
  }
  if (Object.values(plan.elements).some((element) => hasLongHeader(element.table ?? []))) {
    const message = `A table header in the plan is longer than ${MAX_HEADER_CHARACTERS} characters; shorten it in the deck.`;
    return { code: 'table_header_too_long', message };
  }

  const evidenceCharacters = sumOfLengths([...evidence.values()].map((span) => span.text));
  if (evidence.size > MAX_EVIDENCE_SPANS || evidenceCharacters > MAX_EVIDENCE_CHARACTERS) {
    const message =
      `The plan holds ${evidence.size} pieces of evidence with ${evidenceCharacters} characters; at most ${MAX_EVIDENCE_SPANS} pieces ` +
      `and ${MAX_EVIDENCE_CHARACTERS} characters can be checked. Split the deck into smaller decks.`;
    return { code: 'too_much_evidence', message };
  }

  const claims = plan.scenes.flatMap((scene) => claimsToAudit(scene, evidence).claims);
  const comparedCharacters = claims.length * evidenceCharacters + sumOfLengths(claims) * evidence.size;
  if (comparedCharacters > MAX_COMPARED_CHARACTERS) {
    const message =
      `The plan has ${claims.length} sentences that cite no evidence, too many to compare with its ${evidence.size} pieces of evidence; ` +
      'shorten the narration or split the deck into smaller decks.';
    return { code: 'too_much_to_compare', message };
  }
  return null;
}

// Run it after checkPlan and before the report is written.
export function findReportIssue(report: NarrationFactCheck): FactCheckLimitIssue | null {
  const questionCharacters = sumOfLengths(report.questions.map((question) => question.question));
  if (questionCharacters <= MAX_QUESTION_CHARACTERS) {
    return null;
  }
  const message = `The report would hold more than ${MAX_QUESTION_CHARACTERS} characters of questions; shorten the headers of the deck's tables.`;
  return { code: 'report_too_large', message };
}

// The headers a question can name: the cells of the first row and the first cell of each row.
function hasLongHeader(table: string[][]): boolean {
  const headers = [...(table[0] ?? []), ...table.map((row) => row[0] ?? '')];
  return headers.some((header) => header.length > MAX_HEADER_CHARACTERS);
}

function sumOfLengths(texts: string[]): number {
  return texts.reduce((total, text) => total + text.length, 0);
}
