// What a trace says about a whole story run: numbers when it made a story, else an error code. Never
// text: the source, the viewer, the outcome and the story are private. TypeScript checks that where
// the ending is made, and checkedStoryFacts checks the numbers again where they leave for the trace.
import type { GatewayError } from '../gateway/model-gateway.ts';
import type { ProposedStory } from './propose-story.ts';
import type { StoryErrorCode } from './story-error.ts';

const STORY_FACT_NAMES = ['passages', 'passages_read', 'points', 'statements', 'dropped', 'left_out'] as const;

export type StoryFacts = Readonly<Record<(typeof STORY_FACT_NAMES)[number], number>>;
export type StoryFailureCode = GatewayError['code'] | StoryErrorCode | 'stopped' | 'unexpected_error';
export type StoryEnding = { status: 'proposed'; facts: StoryFacts } | { status: 'failed'; code: StoryFailureCode };

export function storyFacts(proposed: ProposedStory, passageCount: number): StoryFacts {
  return {
    passages: passageCount,
    passages_read: proposed.passagesRead,
    points: proposed.points.length,
    statements: proposed.points.flatMap((point) => point.statements).length,
    dropped: proposed.dropped.length,
    left_out: proposed.left_out.length,
  };
}

export function checkedStoryFacts(facts: Readonly<Record<string, unknown>>): Record<string, number> {
  const checkedFacts: Record<string, number> = {};
  for (const name of STORY_FACT_NAMES) {
    const value = facts[name];
    if (typeof value === 'number' && Number.isFinite(value)) {
      checkedFacts[name] = value;
    }
  }
  return checkedFacts;
}
