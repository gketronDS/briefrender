// What is recorded about a plan after its run: what the fact check found, and how much of the
// draft was still there when the video was made. Numbers only, under a name from the lists
// below; TypeScript checks that where the facts are made, and checkedOutcomeFacts checks it
// again where they leave for the trace.
import type { PromptTemplateRef } from './model-gateway.ts';

const OUTCOME_FACT_NAMES = {
  'briefrender.check': [
    'plan_revision',
    'failures',
    'scenes',
    'scenes_compared',
    'scenes_not_compared',
    'sentences_audited',
    'supported_claims',
    'unsupported_claims',
    'questions_asked',
    'questions_answered',
    'questions_unanswerable',
    'elements_differing',
    'elements_not_compared',
  ],
  'briefrender.result': [
    'render_number',
    'plan_revision',
    'times_edited',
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

// A number that is not known is left out.
export type OutcomeFacts<Name extends OutcomeName> = Readonly<Partial<Record<(typeof OUTCOME_FACT_NAMES)[Name][number], number>>>;

// The facts that may leave: the outcome's own names, each with a finite number.
export function checkedOutcomeFacts(name: OutcomeName, facts: Readonly<Record<string, unknown>>): Record<string, number> {
  const checkedFacts: Record<string, number> = {};
  for (const factName of OUTCOME_FACT_NAMES[name]) {
    const value = facts[factName];
    if (typeof value === 'number' && Number.isFinite(value)) {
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
