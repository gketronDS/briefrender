// What a trace says about each planning step: numbers, never text. The deck, the prompts and
// the replies are private, so a fact is a count (or a length in seconds) under a name from
// the fixed list below. TypeScript checks that where the facts are made, and
// checkedStepFacts checks it again where they leave for the trace.
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { planNotes } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { SceneGroup } from './assemble.ts';
import type { DirectorStep } from './director-graph.ts';
import type { NarratedScene } from './narrate.ts';
import { eligibleElements } from './outline.ts';
import type { OutlineReply } from './outline.ts';
import { pythonSplitWhitespace } from './python-text.ts';

const STEP_FACT_NAMES = {
  annotate: ['units', 'elements', 'annotated_elements', 'featurable_elements'],
  outline: ['scenes', 'dropped_units', 'featured_elements', 'requested_scenes'],
  narrate: ['scenes', 'words', 'cited_evidence_spans', 'retried_scenes', 'scenes_with_dropped_citations'],
  assemble: ['scenes', 'total_duration_seconds', 'notes'],
} as const satisfies Record<DirectorStep, readonly string[]>;

// One number for each name in the step's list.
export type StepFacts<Step extends DirectorStep> = Readonly<Record<(typeof STEP_FACT_NAMES)[Step][number], number>>;

// `deck` is the annotated deck.
export function annotateFacts(deck: Deck): StepFacts<'annotate'> {
  const elements = Object.values(deck.elements);
  // A picture gets a score but no evidence and no analysis, so it does not count.
  const annotated = elements.filter((element) => element.evidence.length > 0 || element.analysis !== null);
  const featurableIds = deck.units.flatMap((unit) => eligibleElements(deck, unit).map((element) => element.id));
  return {
    units: deck.units.length,
    elements: elements.length,
    annotated_elements: annotated.length,
    featurable_elements: new Set(featurableIds).size,
  };
}

export function outlineFacts(deck: Deck, reply: OutlineReply, groups: SceneGroup[]): StepFacts<'outline'> {
  const coveredUnitIds = new Set(groups.flatMap((group) => group.unitIds));
  const droppedUnits = deck.units.filter((unit) => !coveredUnitIds.has(unit.id));
  const featuredIds = new Set(groups.flatMap((group) => group.featuredElementIds));
  return {
    scenes: groups.length,
    dropped_units: droppedUnits.length,
    featured_elements: featuredIds.size,
    // Before the rules removed, merged or added any.
    requested_scenes: reply.scenes.length,
  };
}

export function narrateFacts(narrations: NarratedScene[]): StepFacts<'narrate'> {
  // As narrated: the assemble step may still cut a scene's text to its time.
  const wordCounts = narrations.map((narration) => pythonSplitWhitespace(narration.text).length);
  const citedIds = new Set(narrations.flatMap((narration) => narration.evidenceRefs));
  return {
    scenes: narrations.length,
    words: wordCounts.reduce((sum, count) => sum + count, 0),
    cited_evidence_spans: citedIds.size,
    retried_scenes: narrations.filter((narration) => narration.retried).length,
    // narrateScene writes a note only when it dropped a scene's citations.
    scenes_with_dropped_citations: narrations.filter((narration) => narration.note !== null).length,
  };
}

export function assembleFacts(plan: VideoPlan): StepFacts<'assemble'> {
  return {
    scenes: plan.scenes.length,
    total_duration_seconds: plan.total_duration,
    notes: planNotes(plan).length,
  };
}

// The facts that may leave: the step's own names, each with a finite number.
export function checkedStepFacts(step: DirectorStep, facts: Readonly<Record<string, unknown>>): Record<string, number> {
  const checkedFacts: Record<string, number> = {};
  for (const name of STEP_FACT_NAMES[step]) {
    const value = facts[name];
    if (typeof value === 'number' && Number.isFinite(value)) {
      checkedFacts[name] = value;
    }
  }
  return checkedFacts;
}
