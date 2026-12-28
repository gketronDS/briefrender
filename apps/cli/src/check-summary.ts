// How much of the plan the fact check really compared, and the closing lines that say so.
// The report itself comes from checkPlan, unchanged. A scene that cites evidence and has no
// question passes there without a single comparison, so the command must say it.
import type { CheckFailure, CheckSummary, FactQuestion, NarrationFactCheck } from '../../../packages/contracts/src/fact-check.ts';
import type { Deck, VisualElement } from '../../../packages/contracts/src/deck.ts';
import { printableLine } from '../../../packages/contracts/src/printable-text.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { EvidenceComparison } from '../../orchestrator/director/evidence-comparison.ts';
import { claimsToAudit, evidenceById } from '../../orchestrator/director/fact-check-claims.ts';
import { normalizeForMatching } from '../../orchestrator/director/fact-check-text.ts';
import { ANSWERED_RATE_TO_PASS } from '../../orchestrator/director/fact-check.ts';

// Every id is in the summary in plan.json.
const MAX_IDS_SHOWN = 20;

export interface SceneCheck {
  sceneId: string;
  citesEvidence: boolean;
  sentencesAudited: number;
  unsupportedClaims: number;
  questions: FactQuestion[];
  // Whether any part of the narration was compared with any evidence.
  isCompared: boolean;
}

export function checkedScenes(plan: VideoPlan, report: NarrationFactCheck): SceneCheck[] {
  const evidence = evidenceById(plan);
  // Whether a claim is supported depends on its text alone.
  const unsupportedTexts = new Set(report.unsupported_claims.map(({ claim }) => claim));
  // When scenes share an id, checkPlan looks for the answers in the last of them.
  const lastIndexOfId = new Map(plan.scenes.map((scene, index) => [scene.id, index]));

  return plan.scenes.map((scene, index) => {
    const { citesEvidence, claims } = claimsToAudit(scene, evidence);
    const isSearchedForAnswers = lastIndexOfId.get(scene.id) === index;
    const questions = isSearchedForAnswers ? report.questions.filter((question) => question.scene_id === scene.id) : [];
    return {
      sceneId: scene.id,
      citesEvidence,
      sentencesAudited: claims.length,
      unsupportedClaims: claims.filter((claim) => unsupportedTexts.has(claim)).length,
      questions,
      isCompared: claims.length > 0 || questions.some(canBeAnswered),
    };
  });
}

// An empty table cell, or one with only punctuation, asks a question that no narration can
// answer: the reference never matches a text without a letter or digit.
export function canBeAnswered(question: FactQuestion): boolean {
  return normalizeForMatching(question.expected) !== '';
}

export function summarize(scenes: SceneCheck[], report: NarrationFactCheck, comparison: EvidenceComparison): CheckSummary {
  const comparedCount = scenes.filter((scene) => scene.isCompared).length;
  const failures: CheckFailure[] = [];
  if (comparedCount === 0) {
    failures.push('nothing_compared');
  }
  if (!report.passed) {
    failures.push('not_passed');
  }
  if (comparison.differingElementIds.length > 0) {
    failures.push('evidence_differs');
  }
  return {
    failures,
    scenes: scenes.length,
    scenes_compared: comparedCount,
    scenes_not_compared: scenes.filter((scene) => !scene.isCompared).map((scene) => scene.sceneId),
    sentences_audited: scenes.reduce((total, scene) => total + scene.sentencesAudited, 0),
    questions_asked: report.questions.length,
    questions_answered: report.questions.filter((question) => question.correct).length,
    questions_unanswerable: report.questions.filter((question) => !canBeAnswered(question)).length,
    elements_differing: comparison.differingElementIds,
    elements_not_compared: comparison.notComparedElementIds,
  };
}

export function resultLines(scenes: SceneCheck[], summary: CheckSummary): string[] {
  const { questions_asked: asked, questions_answered: answered } = summary;
  const lines = [''];
  if (asked > 0) {
    // Rounded down, so that 69.9% is never shown as the 70% that would pass.
    const answeredPercent = Math.floor((answered * 100) / asked);
    const neededPercent = ANSWERED_RATE_TO_PASS * 100;
    lines.push(`Facts stated by the narration: ${answered} of ${asked} (${answeredPercent}%; ${neededPercent}% needed)`);
  }
  lines.push(`Fact check: ${verdict(summary)}`);
  lines.push(...evidenceLines(summary));

  const notCompared = summary.scenes_not_compared;
  if (notCompared.length > 0) {
    lines.push(`Not compared: ${notCompared.length} of ${countOf(summary.scenes, 'scene')} (${idList(notCompared)}). A wrong number there is not detected by this check.`);
  }
  const askedOnly = scenes.filter((scene) => scene.isCompared && scene.citesEvidence).map((scene) => scene.sceneId);
  if (askedOnly.length > 0) {
    const verb = askedOnly.length === 1 ? 'cites' : 'cite';
    lines.push(`Sentences not audited: ${countOf(askedOnly.length, 'scene')} that ${verb} evidence (${idList(askedOnly)}). A wrong number there shows only if it leaves a fact unstated.`);
  }
  return lines;
}

// The roles of a brief's code blocks. (Printed output in an uploaded deck has the same kind as
// code, but no such role.)
const CODE_ROLES: ReadonlySet<string> = new Set(['code', 'side_code']);

// Code says what is written in a file. A sentence such as "the customer is charged once" needs
// somebody who saw it, and word matching cannot tell the two apart, so a person must look.
export function findScenesCitingOnlyCode(plan: VideoPlan, deck: Deck): string[] {
  const elements = Object.values(deck.elements);
  // An evidence id is its element's id, a colon and the rest (spanId in annotate-chart.ts).
  const citedElement = (evidenceId: string): VisualElement | undefined => elements.find((element) => evidenceId.startsWith(`${element.id}:`));
  const citesOnlyCode = (evidenceIds: string[]): boolean => {
    // An id that leads to nothing is not a second source.
    const cited = evidenceIds.map(citedElement).filter((element) => element !== undefined);
    return cited.length > 0 && cited.every((element) => CODE_ROLES.has(element.role ?? ''));
  };
  return plan.scenes.filter((scene) => citesOnlyCode(scene.narration.evidence_refs)).map((scene) => scene.id);
}

export function onlyCodeLines(sceneIds: string[]): string[] {
  if (sceneIds.length === 0) {
    return [];
  }
  const verb = sceneIds.length === 1 ? 'cites' : 'cite';
  return [`Only code cited: ${countOf(sceneIds.length, 'scene')} that ${verb} nothing but code (${idList(sceneIds)}). Code does not show what the app did, so read the narration there yourself.`];
}

function evidenceLines(summary: CheckSummary): string[] {
  const { elements_differing: differing, elements_not_compared: notCompared } = summary;
  const lines: string[] = [];
  if (differing.length > 0) {
    const elements = `${countOf(differing.length, 'element')} (${idList(differing)})`;
    lines.push(`Evidence differs from deck.json: ${elements}. The check did not run on the evidence the deck holds; run the plan step again on this folder.`);
  }
  if (notCompared.length > 0) {
    const pronoun = notCompared.length === 1 ? 'it' : 'them';
    lines.push(`Evidence not compared with deck.json: ${countOf(notCompared.length, 'element')}, because the deck has no text or values for ${pronoun}.`);
  }
  return lines;
}

function verdict(summary: CheckSummary): string {
  if (summary.failures.includes('nothing_compared')) {
    return 'Nothing was compared, so this is not a pass.';
  }
  if (summary.failures.length > 0) {
    return 'not passed';
  }
  // Never the bare word "passed": a reader would take it for "the numbers were verified".
  const isPartial = summary.scenes_not_compared.length > 0;
  const where = isPartial ? ` in the ${summary.scenes_compared} of ${countOf(summary.scenes, 'scene')} compared` : '';
  return `no unsupported claim found by word matching${where}. This check does not verify numbers, labels or years.`;
}

function countOf(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function idList(ids: string[]): string {
  const shown = ids.slice(0, MAX_IDS_SHOWN).map((id) => printableLine(id)).join(', ');
  const hiddenCount = ids.length - MAX_IDS_SHOWN;
  return hiddenCount > 0 ? `${shown} and ${hiddenCount} more` : shown;
}
