// What is recorded about a plan after its run: what the fact check found, and how much of the
// draft was still there when the video was made. Numbers and yes or no only, under a name from the
// lists below; TypeScript checks that where the facts are made, and checkedOutcomeFacts checks it
// again where they leave for the trace.
import type { PromptTemplateRef } from './model-gateway.ts';

// The names of the check say what the checker did, never that a sentence is right: it matches words,
// and misses most wrong narrations (docs/fact-check.md).
const OUTCOME_FACT_NAMES = {
  'briefrender.check': [
    'plan_revision',
    'checker_failures',
    'scenes',
    'scenes_compared',
    'scenes_not_compared',
    'sentences_audited',
    'sentences_not_audited',
    'checker_matched_claims',
    'checker_unmatched_claims',
    'questions_asked',
    'questions_answered',
    'questions_not_answered',
    'questions_unanswerable',
    'elements_differing',
    'elements_not_compared',
  ],
  'briefrender.result': [
    'render_number',
    'plan_revision',
    'times_edited',
    'edited',
    'seconds_since_draft',
    'draft_sentences',
    'kept_sentences',
    'rewritten_sentences',
    'removed_sentences',
    'added_sentences',
    'share_kept',
    'scenes',
    'scenes_touched',
  ],
} as const;

export type OutcomeName = keyof typeof OUTCOME_FACT_NAMES;

// The command that records each outcome, for messages.
export const COMMAND_OF_OUTCOME: Record<OutcomeName, string> = { 'briefrender.check': 'check', 'briefrender.result': 'render' };

type OutcomeFactValue = number | boolean;

// A fact that is not known is left out.
export type OutcomeFacts<Name extends OutcomeName> = Readonly<Partial<Record<(typeof OUTCOME_FACT_NAMES)[Name][number], OutcomeFactValue>>>;

// The facts that may leave: the outcome's own names, each with a finite number or a yes or no.
export function checkedOutcomeFacts(name: OutcomeName, facts: Readonly<Record<string, unknown>>): Record<string, OutcomeFactValue> {
  const checkedFacts: Record<string, OutcomeFactValue> = {};
  for (const factName of OUTCOME_FACT_NAMES[name]) {
    const value = facts[factName];
    const isFiniteNumber = typeof value === 'number' && Number.isFinite(value);
    if (isFiniteNumber || typeof value === 'boolean') {
      checkedFacts[factName] = value;
    }
  }
  return checkedFacts;
}

// The versions of the prompts that wrote the draft, one key for each, because Langfuse filters
// on top-level metadata keys only: 'plan.outline' becomes plan_outline_version.
export function promptVersionFacts(prompts: readonly PromptTemplateRef[]): Record<string, string> {
  return Object.fromEntries(prompts.map(({ id, version }) => [`${id.replaceAll('.', '_')}_version`, version]));
}
