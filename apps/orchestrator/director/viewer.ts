// Who is watching, in words for a model. The story step and the planner describe the viewer in the
// same way, so that the script speaks to the person the story was chosen for.
import type { Audience } from '../../../packages/contracts/src/brief.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { readDeckViewer } from '../../../packages/contracts/src/drawn-deck.ts';
import { neutralizePromptTags } from './prompt-safety.ts';
import { fillPromptTemplate, sanitizeForPrompt } from './python-text.ts';

const MAX_OUTCOME_CHARACTERS = 200;

// What each kind of viewer brings and wants. It goes into the story, outline and
// narration prompts, so a change here needs a new version of each.
export const AUDIENCE_DESCRIPTIONS: Readonly<Record<Audience, string>> = {
  client:
    'a client who pays for this work or may buy it. They know their own business, not the technology behind this. ' +
    'They want to know what it does for them, what they can rely on, and what is still open.',
  public:
    'the general public. They know nothing about this field and nobody is there to ask. ' +
    'They want to know what this is and why it matters to people like them.',
  executive:
    'an executive who has two minutes and a decision to make. They want the result first, then what it means for the organisation, ' +
    'what it costs or risks, and what they are asked to decide.',
};

export const AUDIENCE_WORDS: readonly string[] = Object.values(AUDIENCE_DESCRIPTIONS);

// The words a prompt gets at its end when the deck names a viewer, else none: a deck without one
// has the prompts it always had. The outcome is what a person typed, so it is data.
export function viewerSection(template: string, deck: Deck): string {
  const { viewer } = readDeckViewer(deck);
  if (viewer === null) {
    return '';
  }
  return fillPromptTemplate(template, {
    audience: AUDIENCE_DESCRIPTIONS[viewer.audience],
    outcome: neutralizePromptTags(sanitizeForPrompt(viewer.outcome, MAX_OUTCOME_CHARACTERS)),
  });
}
