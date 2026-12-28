// The free checks of one plan against what its case expects. They compare text and ids; they
// cannot tell whether a narration is true, clear or well written, and a person still has to read
// it. They do not look at the numbers in a narration.
import type { Deck, VisualElement } from '../../../packages/contracts/src/deck.ts';
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import { VideoPlanSchema, planNotes } from '../../../packages/contracts/src/video-plan.ts';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { annotateDeck } from '../director/annotate.ts';
import { deriveTargetDuration } from '../director/assemble.ts';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import { eligibleElements } from '../director/outline.ts';
import type { PlanSettings } from '../director/plan-settings.ts';
import type { EvaluationCase } from './case-schema.ts';
import { containsPhrase } from './phrase-matching.ts';

// Which checks made a result. Raise it whenever a check, or the way phrases are found, changes:
// results of two checker versions cannot be compared, even for the same dataset version.
// 1: the first checks. 2: alternatives in must_mention, and a case's own shortest length.
export const CHECKER_VERSION = 2;

// The first two are about the machinery: they should pass whoever writes the narration.
export const MACHINERY_CHECKS = ['plan_valid', 'citations_kept'] as const;
export const CONTENT_CHECKS = ['must_cite', 'must_mention', 'must_not_say', 'duration_in_target'] as const;

export type CheckName = (typeof MACHINERY_CHECKS)[number] | (typeof CONTENT_CHECKS)[number];

export interface CheckResult {
  check: CheckName;
  outcome: 'passed' | 'failed';
  // Why it failed, one entry for each thing that is wrong; empty when it passed.
  problems: string[];
}

export interface DurationTarget {
  shortestSeconds: number;
  longestSeconds: number;
}

export function checkPlanAgainstCase(plan: VideoPlan, evaluationCase: EvaluationCase, target: DurationTarget): CheckResult[] {
  const { must_cite, must_mention, must_not_say } = evaluationCase.expected;
  return [
    result('plan_valid', planProblems(plan)),
    result('citations_kept', droppedCitationProblems(plan)),
    result('must_cite', missingCitationProblems(plan, must_cite)),
    result('must_mention', missingPhraseProblems(plan, must_mention)),
    result('must_not_say', forbiddenPhraseProblems(plan, must_not_say)),
    result('duration_in_target', durationProblems(plan, target)),
  ];
}

function result(check: CheckName, problems: string[]): CheckResult {
  return { check, outcome: problems.length === 0 ? 'passed' : 'failed', problems };
}

// ── The plan itself ──────────────────────────────────────────────────────────

function planProblems(plan: VideoPlan): string[] {
  if (!VideoPlanSchema.safeParse(plan).success) {
    return ['the plan does not have the shape of a video plan'];
  }
  if (plan.scenes.length === 0) {
    return ['the plan has no scene'];
  }
  return plan.scenes.flatMap((scene) => {
    const knownIds = new Set(evidenceIdsOf(featuredElements(plan, scene)));
    const unknownIds = scene.narration.evidence_refs.filter((ref) => !knownIds.has(ref));
    return unknownIds.map((ref) => `${scene.id} cites ${quoted(ref)}, which is not evidence of that scene`);
  });
}

function featuredElements(plan: VideoPlan, scene: Scene): VisualElement[] {
  // hasOwn, so an id such as 'constructor' is not read from Object.prototype.
  const ids = scene.element_ids.filter((elementId) => Object.hasOwn(plan.elements, elementId));
  return ids.map((elementId) => plan.elements[elementId] as VisualElement);
}

function evidenceIdsOf(elements: VisualElement[]): string[] {
  return elements.flatMap((element) => element.evidence.map((span) => span.id));
}

// narrateScene keeps the text but drops every citation of a scene that cites unknown ids twice,
// and says so in a note. The note is the only trace that is left in the plan.
const DROPPED_CITATIONS_NOTE = 'cited unknown evidence span ids';

function droppedCitationProblems(plan: VideoPlan): string[] {
  return planNotes(plan).filter((note) => note.includes(DROPPED_CITATIONS_NOTE));
}

// ── The content ──────────────────────────────────────────────────────────────

// A fact counts as cited when any narration cites any piece of evidence of an element that shows
// it. Whether the words around the citation say what the fact says is not checked.
function missingCitationProblems(plan: VideoPlan, factIds: string[]): string[] {
  const citedIds = new Set(plan.scenes.flatMap((scene) => scene.narration.evidence_refs));
  const citedElements = Object.values(plan.elements).filter((element) => element.evidence.some((span) => citedIds.has(span.id)));
  const citedFactIds = new Set(citedElements.flatMap((element) => element.fact_ids ?? []));
  return factIds.filter((factId) => !citedFactIds.has(factId)).map((factId) => `no narration cites the fact ${quoted(factId)}`);
}

// Each scene is searched by itself, so a phrase is never put together from two scenes.
function sceneIdsThatSay(plan: VideoPlan, phrase: string): string[] {
  return plan.scenes.filter((scene) => containsPhrase(scene.narration.text, phrase)).map((scene) => scene.id);
}

function missingPhraseProblems(plan: VideoPlan, mustMention: string[][]): string[] {
  const isSaid = (phrase: string) => sceneIdsThatSay(plan, phrase).length > 0;
  const missing = mustMention.filter((alternatives) => !alternatives.some(isSaid));
  return missing.map((alternatives) => `no narration says ${alternatives.map((phrase) => quoted(phrase)).join(' or ')}`);
}

function forbiddenPhraseProblems(plan: VideoPlan, phrases: string[]): string[] {
  return phrases.flatMap((phrase) => sceneIdsThatSay(plan, phrase).map((sceneId) => `${sceneId} says ${quoted(phrase)}`));
}

// ── The length ───────────────────────────────────────────────────────────────

// Each scene is asked for a whole number of words, so a plan that does exactly what it was asked
// can miss the target by a fraction of a second.
const DURATION_TOLERANCE_SECONDS = 1;

// The length that the outline request asks for: it depends on the deck alone (buildOutlinePrompt).
// The stand-in answers the annotation requests, because their text does not change the length.
export async function durationTarget(deck: Deck, settings: PlanSettings): Promise<DurationTarget> {
  const annotated = await annotateDeck(deck, createFreeStandInGateway(), settings.annotate, settings.factBackedElementIds);
  const featuredCounts = annotated.units.map((unit) => eligibleElements(annotated, unit).length);
  const [shortestSeconds, longestSeconds] = deriveTargetDuration(featuredCounts);
  return { shortestSeconds, longestSeconds };
}

// The length that a case accepts: a case can allow a shorter video than the planner asks for,
// and never demands a longer one.
export function acceptedDuration(asked: DurationTarget, shortestOfCase: number | undefined): DurationTarget {
  const shortestSeconds = Math.min(asked.shortestSeconds, shortestOfCase ?? asked.shortestSeconds);
  return { ...asked, shortestSeconds };
}

function durationProblems(plan: VideoPlan, target: DurationTarget): string[] {
  const { shortestSeconds, longestSeconds } = target;
  const isTooShort = plan.total_duration < shortestSeconds - DURATION_TOLERANCE_SECONDS;
  const isTooLong = plan.total_duration > longestSeconds + DURATION_TOLERANCE_SECONDS;
  if (!isTooShort && !isTooLong) {
    return [];
  }
  return [`the video is ${plan.total_duration.toFixed(1)} s, and the target is ${shortestSeconds} to ${longestSeconds} s`];
}
